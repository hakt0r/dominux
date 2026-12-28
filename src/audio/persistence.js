// persistence — audio defaults/volume/device/stream state.json load, apply and save.

import { INVALID_INDEX } from './pulse/constants.js'
import { plist_get_string } from './pulse/proplist.js'
import { cvolume_to_linear, valid_cvolume } from './pulse/sample.js'
import { expand_cvolume } from './pulse/stream.js'
import {
  client_name,
  find_sink_by_name,
  find_source_by_name,
} from './service/state.js'
import { attach_cards, find_card_by_name, find_card_port } from './service/cards.js'
import { STATE_VERSION, load_state, save_state, state_path } from './state.js'

const the_error = (error) => error

export const persisted_state_path = (options, ctx) => {
  if (typeof options.state_path === 'string' && options.state_path !== '') return options.state_path
  const root = typeof options.state_root === 'string' && options.state_root !== ''
    ? options.state_root
    : ctx?.state
  if (typeof root !== 'string' || root === '') return null
  return state_path(root)
}

export const load_persisted_state = async (options, ctx, log) => {
  const path = persisted_state_path(options, ctx)
  if (path === null) return { path: null, state: null, loaded: false }
  const loaded = await load_state(path, options.state_io ?? {})
  if (!loaded.ok) {
    log(`persistent state ignored: ${loaded.errors.join('; ')}`)
    return { path, state: null, loaded: false }
  }
  return { path, state: loaded.state, loaded: loaded.missing !== true }
}

const control_request = (service, request) =>
  Promise.resolve().then(() => service.control(request)).catch(the_error)

const apply_request = async (service, request, log) => {
  const response = await control_request(service, request)
  if (response instanceof Error) {
    log(`persistent state: ${response.message}`)
    return false
  }
  if (response?.ok !== true) {
    log(`persistent state: ${response?.error ?? 'control request failed'}`)
    return false
  }
  return true
}

const apply_endpoint_entry = async (service, kind, name, entry, log) => {
  if (entry === null || typeof entry !== 'object') return
  if (entry.volume !== null && entry.volume !== undefined) {
    await apply_request(service, { op: 'set_volume', kind, name, cvolume: entry.volume }, log)
  }
  if (typeof entry.mute === 'boolean') {
    await apply_request(service, { op: 'set_mute', kind, name, mute: entry.mute }, log)
  }
}

const apply_device_entry = async (service, name, entry, log) => {
  if (entry === null || typeof entry !== 'object') return
  const card = find_card_by_name(service.state, name)
  if (card === null) return
  if (Number.isInteger(entry.profile)) {
    const profile = card.profiles.find((candidate) => candidate.index === entry.profile) ?? null
    if (profile !== null) {
      await apply_request(service, { op: 'set_profile', id: card.device_id, profile: profile.index }, log)
    }
  }
  const ports = entry.ports ?? {}
  for (const key of ['input', 'output']) {
    const port_name = ports[key]
    if (typeof port_name !== 'string' || port_name === '') continue
    const port = find_card_port(card, port_name)
    if (port === null) continue
    await apply_request(service, {
      op: 'set_port',
      id: card.device_id,
      direction: port.engine_direction,
      port: port.index,
    }, log)
  }
}

export const apply_persisted_state = async (service, state, log = () => {}) => {
  if (state === null || state === undefined) return null
  service.restore = { streams: state.streams ?? {} }
  if (typeof state.default_sink === 'string' && state.default_sink !== '' &&
    find_sink_by_name(service.state, state.default_sink) !== null) {
    await apply_request(service, { op: 'set_default', name: state.default_sink, source: false }, log)
  }
  if (typeof state.default_source === 'string' && state.default_source !== '' &&
    find_source_by_name(service.state, state.default_source) !== null) {
    await apply_request(service, { op: 'set_default', name: state.default_source, source: true }, log)
  }
  for (const [kind, map, lookup] of [
    ['sink', state.sinks, find_sink_by_name],
    ['source', state.sources, find_source_by_name],
  ]) {
    for (const [name, entry] of Object.entries(map ?? {})) {
      if (lookup(service.state, name) === null) continue
      await apply_endpoint_entry(service, kind, name, entry, log)
    }
  }
  for (const [name, entry] of Object.entries(state.devices ?? {})) {
    await apply_device_entry(service, name, entry, log)
  }
  attach_cards(service.state)
  return null
}

const endpoint_entries = (map) => {
  const entries = {}
  for (const record of map.values()) {
    if (record.monitor_of !== undefined && record.monitor_of !== INVALID_INDEX) continue
    if (typeof record.name !== 'string' || record.name === '') continue
    entries[record.name] = {
      volume: { channels: record.volume.channels, values: [...record.volume.values] },
      mute: record.mute === true,
    }
  }
  return entries
}

export const stream_key = (state, record) => {
  const client = state.clients.get(record.client) ?? null
  const stream_app = plist_get_string(record.proplist, 'application.name')
  const app = typeof stream_app === 'string' && stream_app !== '' ? stream_app : client_name(client)
  if (typeof app === 'string' && app !== '') return app
  const media = plist_get_string(record.proplist, 'media.name')
  return typeof media === 'string' && media !== '' ? media : null
}

const stream_entries = (state) => {
  const entries = {}
  for (const record of [...state.sink_inputs.values(), ...state.source_outputs.values()]) {
    const key = stream_key(state, record)
    if (key === null) continue
    entries[key] = {
      volume: { channels: record.cvolume.channels, values: [...record.cvolume.values] },
      mute: record.mute === true,
    }
  }
  return entries
}

const device_entries = (state) => {
  const entries = {}
  for (const card of state.cards.values()) {
    const active = (direction) =>
      card.ports.find((port) => port.direction === direction && port.active === true)?.name ?? null
    entries[card.name] = {
      profile: card.active_profile,
      ports: { input: active(0), output: active(1) },
    }
  }
  return entries
}

export const collect_persisted_state = (service) => ({
  version: STATE_VERSION,
  default_sink: service.state.server.default_sink ?? '',
  default_source: service.state.server.default_source ?? '',
  sinks: endpoint_entries(service.state.sinks),
  sources: endpoint_entries(service.state.sources),
  streams: stream_entries(service.state),
  devices: device_entries(service.state),
})

export const restore_stream_defaults = async (service, record) => {
  const saved = service.restore?.streams ?? null
  if (saved === null || typeof saved !== 'object') return null
  const keys = []
  const client = service.state.clients.get(record.client) ?? null
  const stream_app = plist_get_string(record.proplist, 'application.name')
  const app = typeof stream_app === 'string' && stream_app !== '' ? stream_app : client_name(client)
  if (typeof app === 'string' && app !== '') keys.push(app)
  const media = plist_get_string(record.proplist, 'media.name')
  if (typeof media === 'string' && media !== '') keys.push(media)
  const entry = keys.map((key) => saved[key]).find((value) => value !== undefined && value !== null) ?? null
  if (entry === null) return null
  if (entry.volume !== null && entry.volume !== undefined && valid_cvolume(entry.volume)) {
    const expanded = expand_cvolume(entry.volume, record.sample_spec.channels)
    if (!(expanded instanceof Error)) {
      const linear = cvolume_to_linear(expanded)
      const result = await Promise.resolve()
        .then(() => service.engine.stream_set_volume(record.engine_id, linear, expanded.channels))
        .catch(the_error)
      if (!(result instanceof Error) && linear !== null) record.cvolume = expanded
    }
  }
  if (typeof entry.mute === 'boolean') {
    const result = await Promise.resolve()
      .then(() => service.engine.stream_set_mute(record.engine_id, entry.mute))
      .catch(the_error)
    if (!(result instanceof Error)) record.mute = entry.mute
  }
  return null
}

export const save_persisted_state = async (service, options, ctx, log = () => {}) => {
  const path = persisted_state_path(options, ctx)
  if (path === null) return null
  const state = collect_persisted_state(service)
  const saved = await save_state(path, state, options.state_io ?? {})
  if (!saved.ok) {
    log(`cannot save audio state: ${saved.errors.join('; ')}`)
    return null
  }
  service.state_dirty = false
  return path
}
