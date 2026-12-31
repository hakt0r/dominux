import { attempt } from '../async.js'
import { DXA } from '../backend/audio.js'
import { finite, is_object } from './guards.js'
import { SAMPLE_S16LE } from './pulse/constants.js'
import { snapshot_node, stream_node } from './engine_model.js'
import {
  channel_map_for,
  devices_field,
  endpoint_from_device,
  levels_from_snapshot,
  native_config,
  pair_levels,
  parse_snapshot,
  PULSE_TO_DXA_FORMAT,
  raw_channels,
  snapshot_devices,
  snapshot_streams,
  stream_from_native,
  volume_values,
} from './engine_native_model.js'
import { create_stream_methods } from './engine_native_streams.js'
export const create_engine_adapter = (backend, options, shm_pool = null) => {
  let started = false
  let closed = false
  let snapshot_cache = null
  let known_devices = new Map()
  const stream_meta = new Map()
  const virtual_endpoints = new Map()
  const virtual_defaults = { sink: undefined, source: undefined }
  let next_virtual_id = 1_000_000
  const backend_call = (name, ...args) => {
    const fn = backend[name]
    if (typeof fn !== 'function') return Promise.resolve(new Error(`audio: native backend missing ${name}`))
    return attempt(() => fn(...args))
  }
  const refresh = async () => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return new Error('audio: native engine is not started')
    const text = await backend_call('snapshot')
    if (text instanceof Error) return text
    if (text === null) return snapshot_cache === null ? new Error('audio: native snapshot unavailable') : snapshot_cache
    const parsed = parse_snapshot(text)
    if (parsed instanceof Error) return parsed
    snapshot_cache = parsed
    known_devices = new Map(snapshot_devices(parsed).map((device) => [Number(device.id), device]))
    return parsed
  }
  const guard = (body) => async (...args) => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return new Error('audio: native engine is not started')
    return attempt(() => body(...args))
  }
  const command = async (value) => {
    const result = await attempt(() => value)
    return result instanceof Error ? result : null
  }
  const reset_runtime = () => {
    snapshot_cache = null
    known_devices = new Map()
    stream_meta.clear()
    virtual_endpoints.clear()
    virtual_defaults.sink = undefined
    virtual_defaults.source = undefined
  }
  const start = async (config) => {
    if (closed) return new Error('audio: native engine is closed')
    if (started) return null
    const selected = is_object(config) ? config : (is_object(options.config) ? options.config : {})
    const result = await backend_call('init', JSON.stringify(native_config(selected)))
    if (result instanceof Error && result.code !== DXA.NO_LIB) return result
    started = true
    reset_runtime()
    const snapshot = await refresh()
    if (snapshot instanceof Error && !(result instanceof Error)) {
      started = false
      return snapshot
    }
    return result instanceof Error ? result : null
  }
  const stop = async () => {
    if (closed) return null
    closed = true
    started = false
    reset_runtime()
    if (shm_pool !== null && shm_pool.available === true) await shm_pool.release_all()
    const closed_result = await backend_call('close')
    if (typeof backend.unload === 'function') await attempt(() => backend.unload())
    return closed_result instanceof Error ? closed_result : null
  }
  const stream_methods = create_stream_methods({ backend_call, guard, refresh, stream_meta, shm_pool })
  const virtual_kind_direction = (direction) => (direction === DXA.DIRECTION_CAPTURE ? 'source' : 'sink')
  const virtual_list = (direction) => {
    const kind = virtual_kind_direction(direction)
    return [...virtual_endpoints.values()].filter((entry) => entry.kind === kind).map((entry) => ({
      ...entry.endpoint,
      sample_spec: { ...entry.endpoint.sample_spec },
      channel_map: { ...entry.endpoint.channel_map, positions: [...entry.endpoint.channel_map.positions] },
      volume: [...entry.endpoint.volume],
      ports: entry.endpoint.ports.map((port) => ({ ...port })),
    }))
  }
  const virtual_find = (id) => virtual_endpoints.get(Number(id)) ?? null
  const virtual_name_exists = (name) => [...virtual_endpoints.values()].some((entry) => entry.endpoint.name === name)
  const virtual_by_name = (kind, name) =>
    [...virtual_endpoints.values()].find((entry) => entry.kind === kind && entry.endpoint.name === name) ?? null
  const devices_for = (snapshot, direction) => [
    ...snapshot_devices(snapshot).filter((device) => device.direction === direction)
      .map((device) => endpoint_from_device(device, snapshot)),
    ...virtual_list(direction),
  ]
  const set_default = guard(async (name, source) => {
    const is_source = source === true
    const slot = is_source ? 'source' : 'sink'
    const target = name === null || name === undefined || name === '@NONE@' ? '' : String(name)
    if (target !== '') {
      const direction = is_source ? DXA.DIRECTION_CAPTURE : DXA.DIRECTION_PLAYBACK
      const matches = (device) =>
        device.direction === direction && (device.name === target || device.hw === target)
      let found = snapshot_cache === null
        ? false
        : snapshot_devices(snapshot_cache).some(matches)
      if (snapshot_cache === null) {
        const snapshot = await refresh()
        if (snapshot instanceof Error) return snapshot
        found = snapshot_devices(snapshot).some(matches)
      }
      const virtual = virtual_by_name(slot, target) !== null
      if (!found && !virtual) return new Error(is_source ? 'audio: no such source' : 'audio: no such sink')
      if (virtual) {
        virtual_defaults[slot] = target
        return null
      }
    }
    const result = await backend_call('set_default', target, is_source)
    if (result instanceof Error) return result
    virtual_defaults[slot] = target === '' ? '' : undefined
    return null
  })
  const set_volume = guard(async (id, linear, channels) => {
    const sid = Number(id)
    const virtual = virtual_find(sid)
    if (virtual !== null) {
      const count = Number.isInteger(channels) ? channels : virtual.endpoint.sample_spec.channels
      const values = volume_values(linear, count)
      if (values instanceof Error) return values
      virtual.endpoint.volume = values
      return null
    }
    let device = known_devices.get(sid)
    if (device === undefined) {
      if (stream_meta.has(sid)) return stream_methods.stream_set_volume(sid, linear, channels)
      const snapshot = await refresh()
      if (snapshot instanceof Error) return snapshot
      device = known_devices.get(sid)
      if (device === undefined) {
        if (stream_meta.has(sid)) return stream_methods.stream_set_volume(sid, linear, channels)
        return new Error('audio: engine object not found')
      }
    }
    const count = Number.isInteger(channels) ? channels : raw_channels(device.channels, 2)
    const values = volume_values(linear, count)
    if (values instanceof Error) return values
    const result = await backend_call('set_volume', sid, values, count)
    if (result instanceof Error) return result
    device.volume = [...values]
    return null
  })
  const set_mute = guard(async (id, mute) => {
    const sid = Number(id)
    const virtual = virtual_find(sid)
    if (virtual !== null) {
      virtual.endpoint.mute = mute === true
      return null
    }
    let device = known_devices.get(sid)
    if (device === undefined) {
      if (stream_meta.has(sid)) return stream_methods.stream_set_mute(sid, mute)
      const snapshot = await refresh()
      if (snapshot instanceof Error) return snapshot
      device = known_devices.get(sid)
      if (device === undefined) {
        if (stream_meta.has(sid)) return stream_methods.stream_set_mute(sid, mute)
        return new Error('audio: engine object not found')
      }
    }
    const result = await backend_call('set_mute', sid, mute === true)
    if (result instanceof Error) return result
    device.mute = mute === true
    return null
  })
  const set_profile = guard(async (id, profile) => {
    const value = Number(profile)
    if (!Number.isInteger(value) || value < 0) return new Error('audio: unknown profile')
    const result = await backend_call('set_profile', Number(id), value)
    return result instanceof Error ? result : null
  })
  const set_port = guard(async (id, direction, port) => {
    const raw = Number(direction)
    if (![0, 1, 2].includes(raw)) return new Error('audio: invalid port direction')
    const dir = raw === 0 || raw === 2 ? DXA.DIRECTION_CAPTURE : DXA.DIRECTION_PLAYBACK
    const value = Number(port)
    if (!Number.isInteger(value) || value < 0) return new Error('audio: unknown port')
    const result = await backend_call('set_port', Number(id), dir, value)
    return result instanceof Error ? result : null
  })
  const suspend = guard(async (id, value) => {
    const sid = Number(id)
    const virtual = virtual_find(sid)
    if (virtual !== null) {
      virtual.endpoint.state = value === true ? 1 : 3
      return null
    }
    const result = await backend_call('suspend', sid, value === true)
    return result instanceof Error ? result : null
  })
  const add_endpoint = guard(async (kind, request) => {
    if (kind !== 'sink' && kind !== 'source') return new Error('audio: invalid endpoint kind')
    if (!is_object(request)) return new Error('audio: invalid endpoint request')
    const name = typeof request.name === 'string' && request.name !== '' ? request.name : ''
    if (name === '' || virtual_name_exists(name)) return new Error('audio: endpoint name unavailable')
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    if (snapshot_devices(snapshot).some((device) => device.name === name)) {
      return new Error('audio: endpoint name unavailable')
    }
    const channels = raw_channels(request.sample_spec?.channels ?? request.channels ?? 2)
    const rate = Number(request.sample_spec?.rate ?? 48000)
    const format = PULSE_TO_DXA_FORMAT[request.sample_spec?.format] === undefined
      ? SAMPLE_S16LE
      : request.sample_spec.format
    const id = next_virtual_id
    next_virtual_id += 1
    const volume = volume_values(request.volume ?? 1, channels)
    const endpoint = {
      id,
      name,
      description: typeof request.description === 'string' && request.description !== '' ? request.description : name,
      driver: typeof request.driver === 'string' ? request.driver : 'module-null-sink',
      sample_spec: { format, channels, rate },
      channel_map: channel_map_for(channels),
      volume: volume instanceof Error ? Array.from({ length: channels }, () => 1) : volume,
      mute: request.mute === true,
      latency: 0,
      state: 3,
      device: id,
      card: 0xffffffff,
      ports: [],
      active_port: null,
    }
    virtual_endpoints.set(id, { kind, endpoint })
    return { ...endpoint, sample_spec: { ...endpoint.sample_spec }, volume: [...endpoint.volume], ports: [] }
  })
  const remove_endpoint = guard(async (id) => {
    const entry = virtual_endpoints.get(Number(id)) ?? null
    if (entry === null) return new Error('audio: endpoint not found')
    virtual_endpoints.delete(Number(id))
    if (virtual_defaults[entry.kind] === entry.endpoint.name) virtual_defaults[entry.kind] = undefined
    return null
  })
  const devices = guard(async () => {
    const snapshot = await refresh()
    return snapshot instanceof Error ? snapshot : snapshot_devices(snapshot).map(devices_field)
  })
  const sinks = guard(async () => {
    const snapshot = await refresh()
    return snapshot instanceof Error ? snapshot : devices_for(snapshot, DXA.DIRECTION_PLAYBACK)
  })
  const sources = guard(async () => {
    const snapshot = await refresh()
    return snapshot instanceof Error ? snapshot : devices_for(snapshot, DXA.DIRECTION_CAPTURE)
  })
  const streams = guard(async () => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    return snapshot_streams(snapshot).map((raw) =>
      stream_from_native(raw, snapshot, stream_meta.get(Number(raw.id)) ?? null)
    )
  })
  const snapshot = guard(async () => {
    const raw = await refresh()
    if (raw instanceof Error) return raw
    const sink_list = devices_for(raw, DXA.DIRECTION_PLAYBACK)
    const source_list = devices_for(raw, DXA.DIRECTION_CAPTURE)
    const stream_list = snapshot_streams(raw).map((entry) =>
      stream_from_native(entry, raw, stream_meta.get(Number(entry.id)) ?? null)
    )
    const default_name = (slot, raw_value) =>
      virtual_defaults[slot] !== undefined ? virtual_defaults[slot] : (typeof raw_value === 'string' ? raw_value : '')
    return {
      sink: default_name('sink', raw.default_sink),
      source: default_name('source', raw.default_source),
      levels: levels_from_snapshot(raw),
      devices: snapshot_devices(raw).map(devices_field),
      nodes: [
        ...sink_list.map((entry) => snapshot_node(entry, 'Audio/Sink')),
        ...source_list.map((entry) => snapshot_node(entry, 'Audio/Source')),
        ...stream_list.map(stream_node),
      ],
      status: typeof raw.status === 'string' ? raw.status : '',
      error: typeof raw.error === 'string' ? raw.error : '',
      alsa: raw.alsa === true,
      xruns: finite(raw.xruns),
      underruns: finite(raw.underruns),
      overflows: finite(raw.overflows),
      latency_us: finite(raw.latency_us),
      realtime: raw.realtime === true,
      mlocked: raw.mlocked === true,
      resampled: finite(raw.resampled),
      version: finite(raw.version),
    }
  })
  const levels = guard(async () => {
    const value = await backend_call('levels')
    if (value instanceof Error) return value
    return Array.isArray(value) && value.length >= 4 ? pair_levels(value) : new Error('audio: audio levels unavailable')
  })
  const events = async (max = DXA.MAX_EVENTS) => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return []
    const list = await backend_call('events', max)
    return list instanceof Error ? list : (Array.isArray(list) ? list : [])
  }
  const dispatch = async () => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return 0
    const list = await events()
    return list instanceof Error ? list : list.length
  }
  const fd = async () => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return -1
    const value = await backend_call('event_fd')
    if (value instanceof Error) return value
    const number = Number(value)
    return Number.isFinite(number) ? number : -1
  }
  const version = guard(async () => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return 0
    const value = Number(snapshot.version)
    return Number.isFinite(value) ? value : 0
  })
  const create_shm = async (size) => {
    if (shm_pool === null || !shm_pool.available) return new Error('audio: native shm is unavailable')
    return shm_pool.create_shm(size)
  }
  const release_shm = async (shm_id) => {
    if (shm_pool === null || !shm_pool.available) return new Error('audio: native shm is unavailable')
    return shm_pool.release_shm(shm_id)
  }
  const rescan = guard(async () => command(backend_call('rescan')))
  const reconcile = guard(async () => command(backend_call('reconcile')))
  const shm_available = shm_pool !== null && shm_pool.available === true
  const { stream_push_shm, ...stream_api } = stream_methods
  return {
    kind: 'native',
    memfd: shm_available,
    ...(shm_available ? { create_shm, stream_push_shm, release_shm } : {}),
    backend,
    start,
    stop,
    fd,
    dispatch,
    events,
    version,
    rescan,
    reconcile,
    devices,
    sinks,
    sources,
    streams,
    levels,
    snapshot,
    set_default,
    set_volume,
    set_mute,
    set_profile,
    set_port,
    suspend,
    ...stream_api,
    add_endpoint,
    remove_endpoint,
  }
}
