// control_ops — JSON control mutation handlers over service state and engine.

import {
  INVALID_INDEX,
  SUBSCRIPTION_EVENT_CARD,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_SERVER,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_EVENT_SINK_INPUT,
  SUBSCRIPTION_EVENT_SOURCE,
  SUBSCRIPTION_EVENT_SOURCE_OUTPUT,
} from './pulse/constants.js'
import { plist_get_string } from './pulse/proplist.js'
import {
  cvolume_to_linear,
  linear_to_cvolume,
  percent_to_volume,
  uniform_cvolume,
  valid_cvolume,
} from './pulse/sample.js'
import {
  configured_latency,
  expand_cvolume,
  period_frames_for,
  playback_attr,
  record_attr,
} from './pulse/stream.js'
import { emit_facility } from './service/events.js'
import { engine_diagnostics } from './model.js'
import { set_endpoint_suspended } from './service/idle.js'
import { load_null_module, unload_null_module } from './service/modules.js'
import { rescan_engine } from './service/devices.js'
import {
  find_card,
  find_card_by_name,
  find_card_port,
  find_card_profile,
} from './service/cards.js'
import {
  default_sink,
  default_source,
  find_sink,
  find_sink_by_name,
  find_source,
  find_source_by_name,
  set_default_name,
} from './service/state.js'

const the_error = (error) => error
const facility_of_kind = (kind) =>
  kind === 'sink' ? SUBSCRIPTION_EVENT_SINK : kind === 'source' ? SUBSCRIPTION_EVENT_SOURCE : SUBSCRIPTION_EVENT_SINK_INPUT

const failure = (message) => ({ ok: false, error: String(message) })
const mark_dirty = (service) => {
  if (service !== null && service !== undefined) service.state_dirty = true
}

const find_endpoint = (state, kind, request) => {
  if (typeof request.name === 'string' && request.name !== '') {
    return kind === 'sink' ? find_sink_by_name(state, request.name) : find_source_by_name(state, request.name)
  }
  if (Number.isInteger(request.index)) {
    return kind === 'sink' ? find_sink(state, request.index) : find_source(state, request.index)
  }
  return kind === 'sink' ? default_sink(state) : default_source(state)
}

const stream_matches = (stream, request) => {
  if (typeof request.name === 'string' && request.name !== '') {
    return plist_get_string(stream.proplist, 'media.name') === request.name
  }
  return true
}

const find_any_stream = (state, request) => {
  const wanted = request.direction ?? request.stream_kind ?? null
  const maps = []
  if (wanted !== 'record' && wanted !== 'source_output' && wanted !== 'source') maps.push(state.sink_inputs)
  if (wanted !== 'playback' && wanted !== 'sink_input' && wanted !== 'sink') maps.push(state.source_outputs)
  for (const map of maps) {
    if (Number.isInteger(request.index)) {
      const record = map.get(request.index) ?? null
      if (record !== null) return record
      continue
    }
    if (typeof request.name === 'string' && request.name !== '') {
      const named = [...map.values()].find((stream) => stream_matches(stream, request))
      if (named !== undefined) return named
    }
  }
  return null
}

const volumes_for = (request, channels) => {
  if (request.cvolume !== undefined) {
    if (!valid_cvolume(request.cvolume)) return new Error('audio: invalid cvolume')
    return expand_cvolume(request.cvolume, channels)
  }
  if (request.percent !== undefined) return uniform_cvolume(channels, percent_to_volume(request.percent))
  if (request.linear !== undefined) return linear_to_cvolume(channels, request.linear)
  return new Error('audio: volume request needs percent, linear or cvolume')
}

const apply_flat_volume = async (service, stream) => {
  if (service.config?.flat_volumes !== true) return
  const kind = stream.direction === 'record' ? 'source' : 'sink'
  const target = kind === 'sink' ? find_sink(service.state, stream.sink) : find_source(service.state, stream.source)
  if (target === null) return
  const map = kind === 'sink' ? service.state.sink_inputs : service.state.source_outputs
  const slot = kind === 'sink' ? 'sink' : 'source'
  let peak = 0
  for (const entry of map.values()) {
    if (entry[slot] !== target.index) continue
    const values = cvolume_to_linear(entry.cvolume) ?? []
    peak = Math.max(peak, ...values)
  }
  if (peak <= 0) return
  const channels = target.sample_spec.channels
  const result = await Promise.resolve()
    .then(() => service.engine.set_volume(target.engine_id, peak, channels))
    .catch(the_error)
  if (result instanceof Error) return
  target.volume = uniform_cvolume(channels, linear_to_volume(peak))
  emit_facility(service.state, facility_of_kind(kind), SUBSCRIPTION_EVENT_CHANGE, target.index)
}

const linear_to_volume = (linear) => linear_to_cvolume(1, linear).values[0]

const apply_volume = async (service, request) => {
  const kind = request.kind ?? 'sink'
  const record = kind === 'stream' ? find_any_stream(service.state, request) : find_endpoint(service.state, kind, request)
  if (record === null) return failure('audio target not found')
  const channels = record.sample_spec.channels
  const cvolume = volumes_for(request, channels)
  if (cvolume instanceof Error) return failure(cvolume.message)
  const linear = cvolume_to_linear(cvolume)
  const result = await Promise.resolve()
    .then(() => kind === 'stream'
      ? service.engine.stream_set_volume(record.engine_id, linear, channels)
      : service.engine.set_volume(record.engine_id, linear, channels))
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  if (kind === 'stream') {
    record.cvolume = cvolume
    await apply_flat_volume(service, record)
  } else record.volume = cvolume
  mark_dirty(service)
  const facility = kind === 'stream'
    ? (record.direction === 'record' ? SUBSCRIPTION_EVENT_SOURCE_OUTPUT : SUBSCRIPTION_EVENT_SINK_INPUT)
    : facility_of_kind(kind)
  emit_facility(service.state, facility, SUBSCRIPTION_EVENT_CHANGE, record.index)
  return { ok: true, state: await service.snapshot() }
}

const apply_mute = async (service, request) => {
  const kind = request.kind ?? 'sink'
  const record = kind === 'stream' ? find_any_stream(service.state, request) : find_endpoint(service.state, kind, request)
  if (record === null) return failure('audio target not found')
  const mute = request.mute === true
  const result = await Promise.resolve()
    .then(() => kind === 'stream'
      ? service.engine.stream_set_mute(record.engine_id, mute)
      : service.engine.set_mute(record.engine_id, mute))
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  record.mute = mute
  mark_dirty(service)
  const facility = kind === 'stream'
    ? (record.direction === 'record' ? SUBSCRIPTION_EVENT_SOURCE_OUTPUT : SUBSCRIPTION_EVENT_SINK_INPUT)
    : facility_of_kind(kind)
  emit_facility(service.state, facility, SUBSCRIPTION_EVENT_CHANGE, record.index)
  return { ok: true, state: await service.snapshot() }
}

const apply_default = async (service, request) => {
  const source = request.source === true
  const raw = request.name
  const target = raw === null || raw === undefined || raw === '@NONE@' ? null : raw
  if (target !== null) {
    const found = source ? find_source_by_name(service.state, target) : find_sink_by_name(service.state, target)
    if (found === null) return failure('audio target not found')
  }
  const result = await Promise.resolve()
    .then(() => service.engine.set_default(target, source))
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  set_default_name(service.state, target, source)
  mark_dirty(service)
  emit_facility(service.state, SUBSCRIPTION_EVENT_SERVER, SUBSCRIPTION_EVENT_CHANGE, 0)
  return { ok: true, state: await service.snapshot() }
}

const find_card_for_request = (state, request) => {
  if (Number.isInteger(request.card)) return find_card(state, request.card)
  if (typeof request.card === 'string' && request.card !== '') return find_card_by_name(state, request.card)
  if (Number.isInteger(request.id)) {
    return [...state.cards.values()].find((card) => card.device_id === request.id) ?? null
  }
  return null
}

const canonical_direction = (value) => {
  if (typeof value === 'string') {
    const text = value.toLowerCase()
    return text === 'output' || text === 'out' || text === 'playback' ? 1 : 0
  }
  const number = Number(value)
  if (number === 1) return 1
  return 0
}

const apply_profile = async (service, request, card) => {
  const raw = request.profile
  const profile = typeof raw === 'string'
    ? find_card_profile(card, raw)
    : card.profiles.find((entry) => entry.index === Number(raw)) ?? null
  if (profile === null) return failure('audio: unknown profile')
  const result = await Promise.resolve()
    .then(() => service.engine.set_profile(card.device_id, profile.index))
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  card.active_profile = profile.index
  return null
}

const apply_port = async (service, request, card) => {
  const canonical = canonical_direction(request.direction)
  const index = Number(request.port)
  const port = card.ports.find((entry) => entry.index === index && entry.direction === canonical) ?? null
  if (port === null) return failure('audio: unknown port')
  const result = await Promise.resolve()
    .then(() => service.engine.set_port(card.device_id, port.engine_direction, port.index))
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  for (const entry of card.ports) {
    if (entry.direction === port.direction) entry.active = entry.index === port.index
  }
  for (const record of [...service.state.sinks.values(), ...service.state.sources.values()]) {
    if (record.device !== card.device_id) continue
    for (const entry of record.ports ?? []) {
      if (entry.direction === port.direction) entry.active = entry.index === port.index
    }
    record.active_port = port.name
  }
  return null
}

const apply_device_change = async (service, request) => {
  const card = find_card_for_request(service.state, request)
  if (card === null) return failure('audio: device not found')
  const failure_value = request.op === 'set_profile'
    ? await apply_profile(service, request, card)
    : await apply_port(service, request, card)
  if (failure_value instanceof Error) return failure(failure_value.message)
  mark_dirty(service)
  emit_facility(service.state, SUBSCRIPTION_EVENT_CARD, SUBSCRIPTION_EVENT_CHANGE, card.index)
  return { ok: true, state: await service.snapshot() }
}

const apply_suspend = async (service, request) => {
  const kind = request.kind === 'source' ? 'source' : 'sink'
  const targets = request.all === true
    ? [...(kind === 'sink' ? service.state.sinks : service.state.sources).values()]
        .filter((entry) => entry.monitor_of === INVALID_INDEX || entry.monitor_of === undefined)
    : [find_endpoint(service.state, kind, request)].filter((entry) => entry !== null)
  if (targets.length === 0) return failure('audio target not found')
  for (const record of targets) {
    const result = await set_endpoint_suspended(service, record, kind, request.suspend === true)
    if (result instanceof Error) return failure(result.message)
  }
  return { ok: true, state: await service.snapshot() }
}

const apply_rescan = async (service) => {
  await rescan_engine(service)
  return { ok: true, state: await service.snapshot() }
}

const target_endpoint = (service, request) => {
  const source = request.source === true || request.kind === 'source'
  const raw = request.device ?? request.target
  if (typeof raw === 'string' && raw !== '') {
    return source ? find_source_by_name(service.state, raw) : find_sink_by_name(service.state, raw)
  }
  if (Number.isInteger(request.device_index)) {
    return source ? find_source(service.state, request.device_index) : find_sink(service.state, request.device_index)
  }
  return null
}

const apply_move = async (service, request) => {
  const record = find_any_stream(service.state, {
    index: Number.isInteger(request.index) ? request.index : -1,
    direction: request.kind === 'source_output' ? 'source_output' : request.direction,
  })
  if (record === null) return failure('audio stream not found')
  return move_stream_record(service, record, request)
}

const move_stream_record = async (service, record, request) => {
  const target = target_endpoint(service, {
    ...request,
    source: record.direction === 'record' || request.source === true,
  })
  if (target === null) return failure('audio target not found')
  const result = await Promise.resolve()
    .then(() => service.engine.stream_set_target(record.engine_id, target.name))
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  if (record.direction === 'record') {
    record.source = target.index
    record.source_name = target.name
  } else {
    record.sink = target.index
    record.target_name = target.name
  }
  mark_dirty(service)
  const facility = record.direction === 'record' ? SUBSCRIPTION_EVENT_SOURCE_OUTPUT : SUBSCRIPTION_EVENT_SINK_INPUT
  emit_facility(service.state, facility, SUBSCRIPTION_EVENT_CHANGE, record.index)
  return { ok: true, state: await service.snapshot() }
}

const apply_buffer_attr = async (service, request) => {
  const record = find_any_stream(service.state, {
    index: Number.isInteger(request.index) ? request.index : -1,
    direction: request.direction,
  })
  if (record === null) return failure('audio stream not found')
  const requested = request.attr ?? request
  const frame_size = record.frame_size
  const attr = record.direction === 'record'
    ? record_attr(requested, record.sample_spec, frame_size, service.config)
    : playback_attr(requested, record.sample_spec, frame_size, service.config)
  const result = await Promise.resolve()
    .then(() => typeof service.engine.stream_buffer_attr === 'function'
      ? service.engine.stream_buffer_attr(record.engine_id, attr)
      : null)
    .catch(the_error)
  if (result instanceof Error) return failure(result.message)
  record.buffer_attr = attr
  if (Number.isInteger(attr.maxlength) && attr.maxlength > 0) record.capacity_bytes = attr.maxlength
  record.latency = configured_latency(record.sample_spec, period_frames_for(service.config))
  return { ok: true, state: await service.snapshot() }
}

const apply_load_module = async (service, request) => {
  const loaded = await load_null_module(service, request.name, request.argument ?? request.args ?? '')
  if (loaded instanceof Error) return failure(loaded.message)
  mark_dirty(service)
  return { ok: true, index: loaded.module.index, state: await service.snapshot() }
}

const apply_unload_module = async (service, request) => {
  const unloaded = await unload_null_module(service, Number(request.index))
  if (unloaded instanceof Error) return failure(unloaded.message)
  mark_dirty(service)
  return { ok: true, state: await service.snapshot() }
}

const status_report = async (service) => ({
  ok: true,
  status: service.status(),
  degraded: service.degraded,
  stats: { ...service.state.stats },
  clients: service.connections.length,
  sinks: service.state.sinks.size,
  sources: service.state.sources.size,
  cards: service.state.cards.size,
  modules: service.state.modules.size,
  ...(await engine_diagnostics(service)),
  bt: typeof service.bt_audio?.snapshot === 'function' ? service.bt_audio.snapshot() : null,
})

export const handle_control_op = async (service, request, op) => {
  if (op === 'snapshot') return { ok: true, state: await service.snapshot() }
  if (op === 'levels') {
    const snapshot = await service.snapshot()
    return { ok: true, levels: snapshot.levels }
  }
  if (op === 'devices') {
    const snapshot = await service.snapshot()
    return { ok: true, devices: snapshot.devices }
  }
  if (op === 'status') return status_report(service)
  if (op === 'set_default') return apply_default(service, request)
  if (op === 'set_volume') return apply_volume(service, request)
  if (op === 'set_mute') return apply_mute(service, request)
  if (op === 'set_profile' || op === 'set_port') return apply_device_change(service, request)
  if (op === 'suspend') return apply_suspend(service, request)
  if (op === 'rescan') return apply_rescan(service)
  if (op === 'move') return apply_move(service, request)
  if (op === 'set_buffer_attr') return apply_buffer_attr(service, request)
  if (op === 'load_module') return apply_load_module(service, request)
  if (op === 'unload_module') return apply_unload_module(service, request)
  return failure(`unknown control op: ${String(op ?? '')}`)
}

export const failure_value = failure

