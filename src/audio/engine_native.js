// engine_native — engine facade over libdominux-audio.so.1 via src/backend/audio.js.

import { DXA, open_audio_backend } from '../backend/audio.js'
import { load_shim } from '../backend/shim.js'
import { create_native_shm } from './native_shm.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_FRONT_CENTER,
  CHANNEL_POSITION_LFE,
  CHANNEL_POSITION_MONO,
  CHANNEL_POSITION_REAR_LEFT,
  CHANNEL_POSITION_REAR_RIGHT,
  CHANNEL_POSITION_SIDE_LEFT,
  CHANNEL_POSITION_SIDE_RIGHT,
  SAMPLE_FLOAT32LE,
  SAMPLE_S16LE,
  SAMPLE_S24_32LE,
  SAMPLE_S32LE,
} from './pulse/constants.js'
import { sample_width } from './pulse/sample.js'
import { snapshot_node, stream_node } from './engine_model.js'

const the_error = (error) => error
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const DXA_FORMAT_S24_32LE = 4
const PULSE_TO_DXA_FORMAT = Object.freeze({
  [SAMPLE_S16LE]: DXA.FORMAT_S16LE,
  [SAMPLE_FLOAT32LE]: DXA.FORMAT_FLOAT32LE,
  [SAMPLE_S32LE]: DXA.FORMAT_S32LE,
  [SAMPLE_S24_32LE]: DXA_FORMAT_S24_32LE,
})
const DXA_TO_PULSE_FORMAT = Object.freeze({
  [DXA.FORMAT_S16LE]: SAMPLE_S16LE,
  [DXA.FORMAT_FLOAT32LE]: SAMPLE_FLOAT32LE,
  [DXA.FORMAT_S32LE]: SAMPLE_S32LE,
  [DXA_FORMAT_S24_32LE]: SAMPLE_S24_32LE,
})
const DXA_TO_DIRECTION = Object.freeze({
  [DXA.DIRECTION_PLAYBACK]: 'playback',
  [DXA.DIRECTION_CAPTURE]: 'record',
})
const DIRECTION_TO_DXA = Object.freeze({
  playback: DXA.DIRECTION_PLAYBACK,
  record: DXA.DIRECTION_CAPTURE,
})
const CHANNEL_POSITIONS = Object.freeze([
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_FRONT_CENTER,
  CHANNEL_POSITION_REAR_LEFT,
  CHANNEL_POSITION_REAR_RIGHT,
  CHANNEL_POSITION_LFE,
  CHANNEL_POSITION_SIDE_LEFT,
  CHANNEL_POSITION_SIDE_RIGHT,
])

const native_config = (config) => ({
  sample_rate: is_object(config) && Number.isInteger(config.sample_rate) ? config.sample_rate : 48000,
  latency_preset: is_object(config) && typeof config.latency_preset === 'string' ? config.latency_preset : 'normal',
  flat_volumes: is_object(config) && config.flat_volumes === true,
  suspend_timeout_ms: is_object(config) && Number.isInteger(config.suspend_timeout_ms)
    ? config.suspend_timeout_ms
    : 5000,
  mlock: is_object(config) && config.mlock === true,
  pro_audio: is_object(config) && config.pro_audio === true,
})

const parse_snapshot = (text) => {
  if (typeof text !== 'string') return new Error('audio: native snapshot must be JSON text')
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return new Error(`audio: invalid native snapshot JSON: ${error.message}`)
  }
  return is_object(parsed) ? parsed : new Error('audio: invalid native snapshot')
}

const raw_channels = (value, fallback = 2) => {
  const count = Number(value)
  return Number.isInteger(count) && count >= 1 && count <= DXA.MAX_CHANNELS ? count : fallback
}

const channel_map_for = (channels) => {
  const count = raw_channels(channels)
  if (count === 1) return { channels: 1, positions: [CHANNEL_POSITION_MONO] }
  return { channels: count, positions: CHANNEL_POSITIONS.slice(0, count) }
}

const volume_values = (linear, channels) => {
  const count = Number(channels)
  if (!Number.isInteger(count) || count < 1 || count > DXA.MAX_CHANNELS) {
    return new Error('audio: invalid volume channels')
  }
  const source = Array.isArray(linear) ? linear : [linear]
  const values = []
  for (let index = 0; index < count; index += 1) {
    const value = Number(source[index] ?? source[0] ?? 1)
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
      return new Error('audio: invalid volume value')
    }
    values.push(value)
  }
  return values
}

const snapshot_devices = (snapshot) =>
  Array.isArray(snapshot?.devices) ? snapshot.devices.filter(is_object) : []
const snapshot_streams = (snapshot) =>
  Array.isArray(snapshot?.streams) ? snapshot.streams.filter(is_object) : []

const snapshot_rate = (snapshot) => {
  const rate = Number(snapshot?.config?.sample_rate)
  return Number.isInteger(rate) && rate > 0 ? rate : 48000
}

const snapshot_period = (snapshot) => {
  const frames = Number(snapshot?.config?.period_frames)
  return Number.isInteger(frames) && frames > 0 ? frames : 1024
}

const snapshot_latency = (snapshot) =>
  Math.round((snapshot_period(snapshot) * 1_000_000) / snapshot_rate(snapshot))

const levels_from_snapshot = (snapshot) => {
  const list = Array.isArray(snapshot?.levels) ? snapshot.levels : []
  const value = (index) => {
    const parsed = Number(list[index])
    return Number.isFinite(parsed) ? parsed : 0
  }
  return { sink: [value(0), value(1)], source: [value(2), value(3)] }
}

const endpoint_from_device = (device, snapshot) => {
  const channels = raw_channels(device.channels, Array.isArray(device.volume) ? device.volume.length : 2)
  const volume = volume_values(device.volume, channels)
  const safe_volume = volume instanceof Error ? Array.from({ length: channels }, () => 1) : volume
  const state = device.suspended === true ? 1 : device.active === false ? 2 : 3
  const id = Number(device.id) || 0
  return {
    id,
    name: typeof device.name === 'string' ? device.name : '',
    description: typeof device.description === 'string' && device.description !== ''
      ? device.description
      : String(device.name ?? ''),
    driver: 'dominux-audio',
    sample_spec: { format: SAMPLE_S16LE, channels, rate: snapshot_rate(snapshot) },
    channel_map: channel_map_for(channels),
    volume: safe_volume,
    mute: device.mute === true,
    latency: snapshot_latency(snapshot),
    state,
    device: id,
    card: 0xffffffff,
    ports: [],
    active_port: null,
  }
}

const canonical_direction = (value) => {
  if (typeof value === 'string') {
    return /output|out|playback/i.test(value) ? 1 : 0
  }
  return Number(value) === 1 ? 1 : 0
}

const native_profile = (entry, fallback_index) => {
  const value = is_object(entry) ? entry : {}
  const index = Number.isInteger(value.index) ? value.index : fallback_index
  const name = typeof value.name === 'string' && value.name !== ''
    ? value.name
    : (index === 0 ? 'off' : 'analog-stereo')
  return {
    index,
    name,
    description: typeof value.description === 'string' && value.description !== ''
      ? value.description
      : (name === 'off' ? 'Off' : 'Analog Stereo'),
    priority: Number.isInteger(value.priority) ? value.priority : (index === 0 ? 0 : 100),
    available: Number.isInteger(value.available) ? value.available : 2,
    sinks: Array.isArray(value.sinks) ? value.sinks : [],
    sources: Array.isArray(value.sources) ? value.sources : [],
  }
}

const native_port = (entry, fallback_index, device_id, device_direction) => {
  const value = is_object(entry) ? entry : {}
  const index = Number.isInteger(value.index) ? value.index : fallback_index
  const name = typeof value.name === 'string' && value.name !== ''
    ? value.name
    : (device_direction === DXA.DIRECTION_CAPTURE ? '[In] Default' : '[Out] Default')
  return {
    index,
    direction: canonical_direction(value.direction ?? (device_direction === DXA.DIRECTION_CAPTURE ? 0 : 1)),
    engine_direction: Number.isInteger(value.engine_direction)
      ? value.engine_direction
      : canonical_direction(value.direction ?? (device_direction === DXA.DIRECTION_CAPTURE ? 0 : 1)),
    device: Number.isInteger(value.device) ? value.device : device_id,
    name,
    description: typeof value.description === 'string' && value.description !== '' ? value.description : name,
    priority: Number.isInteger(value.priority) ? value.priority : 0,
    available: Number.isInteger(value.available) ? value.available : 2,
    active: value.active === true,
    profiles: Array.isArray(value.profiles) ? value.profiles : [],
    availability_group: typeof value.availability_group === 'string' ? value.availability_group : null,
    type: Number.isInteger(value.type) ? value.type : 0,
    latency_offset: Number.isFinite(Number(value.latency_offset)) ? Math.trunc(Number(value.latency_offset)) : 0,
  }
}

const devices_field = (device) => {
  const profile = Number.isInteger(device.profile) ? device.profile : 0
  const port = Number(device.port)
  const legacy_ports = Number.isInteger(port) && port > 0
    ? [{
        index: port,
        direction: device.direction === DXA.DIRECTION_CAPTURE ? 0 : 1,
        device: Number(device.id) || 0,
        name: `port-${port}`,
        description: `Port ${port}`,
        available: 2,
        active: true,
      }]
    : []
  const raw_profiles = Array.isArray(device.profiles) && device.profiles.length > 0
    ? device.profiles
    : [{ index: profile, name: profile === 0 ? 'off' : 'analog-stereo', available: 2 }]
  const raw_ports = Array.isArray(device.ports) && device.ports.length > 0 ? device.ports : legacy_ports
  return {
    id: Number(device.id) || 0,
    name: typeof device.name === 'string' ? device.name : '',
    description: typeof device.description === 'string' && device.description !== ''
      ? device.description
      : String(device.name ?? ''),
    class: 'Audio/Device',
    formFactor: device.direction === DXA.DIRECTION_CAPTURE ? 'microphone' : 'speaker',
    profile,
    profiles: raw_profiles.map((entry, index) => native_profile(entry, index === 0 ? profile : index)),
    ports: raw_ports.map((entry, index) =>
      native_port(entry, index, Number(device.id) || 0, device.direction)),
  }
}

const stream_from_native = (raw, snapshot, meta) => {
  const id = Number(raw.id) || 0
  const info = meta ?? {}
  const direction = DXA_TO_DIRECTION[raw.direction] ?? info.direction ?? 'playback'
  const format = DXA_TO_PULSE_FORMAT[raw.format] ?? info.format ?? SAMPLE_S16LE
  const channels = raw_channels(raw.channels, info.channels ?? 2)
  const rate = Number.isInteger(raw.rate) && raw.rate > 0 ? raw.rate : (info.rate ?? snapshot_rate(snapshot))
  const width = sample_width(format)
  const frame_size = width > 0 ? width * channels : (info.frame_size ?? channels * 2)
  const capacity = Number.isInteger(info.capacity_bytes) && info.capacity_bytes > 0
    ? info.capacity_bytes
    : (Number.isInteger(info.ring_frames) && info.ring_frames > 0 ? info.ring_frames * frame_size : 1024 * frame_size)
  const queued_frames = Number(raw.queued)
  const volume = volume_values(raw.volume, channels)
  const safe_volume = volume instanceof Error ? Array.from({ length: channels }, () => 1) : volume
  const target = typeof raw.target === 'string' && raw.target !== '' ? raw.target : null
  const media = typeof info.media === 'string' ? info.media : ''
  const name = typeof info.name === 'string' && info.name !== '' ? info.name : `${direction}-${id}`
  return {
    id,
    direction,
    format,
    rate,
    channels,
    frame_size,
    capacity_bytes: capacity,
    queued_bytes: (Number.isFinite(queued_frames) ? Math.max(0, queued_frames) : 0) * frame_size,
    corked: raw.corked === true,
    started: raw.started === true,
    running: raw.corked !== true,
    draining: raw.draining === true,
    position_frames: Number.isFinite(Number(raw.position)) ? Number(raw.position) : 0,
    target,
    name,
    media,
    description: typeof info.description === 'string' && info.description !== '' ? info.description : media,
    app: typeof info.app === 'string' ? info.app : '',
    client: info.client ?? null,
    device: Number.isInteger(info.device) ? info.device : 10,
    volume: safe_volume,
    mute: raw.mute === true,
  }
}

const create_engine_adapter = (backend, options, shm_pool = null) => {
  let started = false
  let closed = false
  let snapshot_cache = null
  let stream_meta = new Map()
  const virtual_endpoints = new Map()
  const virtual_defaults = { sink: undefined, source: undefined }
  let next_virtual_id = 1_000_000

  const backend_call = (name, ...args) => {
    const fn = backend[name]
    if (typeof fn !== 'function') return Promise.resolve(new Error(`audio: native backend missing ${name}`))
    return Promise.resolve().then(() => fn(...args)).catch(the_error)
  }

  const refresh = async () => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return new Error('audio: native engine is not started')
    const text = await backend_call('snapshot')
    if (text instanceof Error) return text
    if (text === null) {
      return snapshot_cache === null ? new Error('audio: native snapshot unavailable') : snapshot_cache
    }
    const parsed = parse_snapshot(text)
    if (parsed instanceof Error) return parsed
    snapshot_cache = parsed
    return parsed
  }

  const guard = (body) => async (...args) => {
    if (closed) return new Error('audio: native engine is closed')
    if (!started) return new Error('audio: native engine is not started')
    return Promise.resolve().then(() => body(...args)).catch(the_error)
  }

  const stream_lookup = (id) => stream_meta.get(Number(id)) ?? null
  const missing_stream = () => new Error('audio: stream not found')

  const queued_bytes_of = async (id, meta) => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return 0
    const raw = snapshot_streams(snapshot).find((entry) => Number(entry.id) === Number(id))
    if (raw === undefined) return 0
    const frames = Number(raw.queued)
    return (Number.isFinite(frames) ? Math.max(0, frames) : 0) * meta.frame_size
  }

  const command = async (value) => {
    const result = await Promise.resolve().then(() => value).catch(the_error)
    return result instanceof Error ? result : null
  }

  const destroy_stream = async (id) => {
    const result = await backend_call('stream_destroy', id)
    stream_meta.delete(Number(id))
    return result instanceof Error ? result : null
  }

  const apply_stream_options = async (id, meta, request) => {
    if (meta.target !== null) {
      const result = await backend_call('stream_set_target', id, meta.target)
      if (result instanceof Error) return result
    }
    if (request.volume !== undefined) {
      const result = await backend_call('stream_set_volume', id, meta.volume, meta.channels)
      if (result instanceof Error) return result
    }
    if (meta.mute) {
      const result = await backend_call('stream_set_mute', id, true)
      if (result instanceof Error) return result
    }
    if (request.corked === true) {
      const result = await backend_call('stream_cork', id, true)
      return result instanceof Error ? result : null
    }
    const result = await backend_call('stream_start', id)
    return result instanceof Error ? result : null
  }

  const stream_validate = (request) => {
    if (!is_object(request)) return new Error('audio: invalid stream request')
    const direction = request.direction === 'record'
      ? 'record'
      : request.direction === 'playback' || request.direction === undefined
        ? 'playback'
        : null
    if (direction === null) return new Error('audio: invalid stream direction')
    const format = request.format ?? SAMPLE_FLOAT32LE
    const dxa_format = PULSE_TO_DXA_FORMAT[format]
    if (dxa_format === undefined) return new Error('audio: unsupported stream format')
    const channel_value = request.channels === undefined ? 2 : Number(request.channels)
    if (!Number.isInteger(channel_value) || channel_value < 1 || channel_value > DXA.MAX_CHANNELS) {
      return new Error('audio: invalid stream channels')
    }
    const channels = channel_value
    const rate = Number(request.rate ?? 48000)
    if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) return new Error('audio: invalid stream rate')
    const ring_frames = Number.isInteger(request.ring_frames) && request.ring_frames > 0 ? request.ring_frames : 1024
    if (ring_frames > 262144) return new Error('audio: stream ring too large')
    const width = sample_width(format)
    if (!Number.isInteger(width) || width <= 0) return new Error('audio: invalid stream sample width')
    return { direction, format, dxa_format, channels, rate, ring_frames, frame_size: width * channels }
  }

  const stream_create = guard(async (request) => {
    const checked = stream_validate(request)
    if (checked instanceof Error) return checked
    const created = await backend_call(
      'stream_new',
      DIRECTION_TO_DXA[checked.direction],
      checked.dxa_format,
      checked.rate,
      checked.channels,
      checked.ring_frames,
    )
    if (created instanceof Error) return created
    const id = Number(created)
    if (!Number.isInteger(id) || id < 0) return new Error('audio: engine returned an invalid stream')
    const volume = volume_values(request.volume ?? 1, checked.channels)
    if (volume instanceof Error) {
      await destroy_stream(id)
      return volume
    }
    const meta = {
      id,
      direction: checked.direction,
      format: checked.format,
      rate: checked.rate,
      channels: checked.channels,
      frame_size: checked.frame_size,
      ring_frames: checked.ring_frames,
      capacity_bytes: checked.ring_frames * checked.frame_size,
      name: typeof request.name === 'string' && request.name !== '' ? request.name : `${checked.direction}-${id}`,
      description: typeof request.description === 'string'
        ? request.description
        : (typeof request.media === 'string' ? request.media : ''),
      media: typeof request.media === 'string' ? request.media : '',
      app: typeof request.app === 'string' ? request.app : '',
      client: Number.isInteger(request.client) ? request.client : null,
      device: Number.isInteger(request.device) ? request.device : 10,
      target: typeof request.target === 'string' && request.target !== '' ? request.target : null,
      volume,
      mute: request.mute === true,
    }
    stream_meta.set(id, meta)
    const applied = await apply_stream_options(id, meta, request)
    if (applied instanceof Error) {
      await destroy_stream(id)
      return applied
    }
    return {
      id,
      frame_size: meta.frame_size,
      rate: meta.rate,
      channels: meta.channels,
      capacity_bytes: meta.capacity_bytes,
    }
  })

  const stream_set_volume = guard(async (id, linear, channels) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    const count = Number.isInteger(channels) ? channels : meta.channels
    const values = volume_values(linear, count)
    if (values instanceof Error) return values
    const result = await backend_call('stream_set_volume', sid, values, count)
    if (result instanceof Error) return result
    meta.volume = values
    return null
  })

  const stream_set_mute = guard(async (id, mute) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    const result = await backend_call('stream_set_mute', sid, mute === true)
    if (result instanceof Error) return result
    meta.mute = mute === true
    return null
  })

  const stream_set_target = guard(async (id, target) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    const text = String(target ?? '')
    const result = await backend_call('stream_set_target', sid, text)
    if (result instanceof Error) return result
    meta.target = text === '' ? null : text
    return null
  })

  const stream_lifecycle = (method, transform = () => []) => guard(async (id, ...rest) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    const result = await backend_call(method, sid, ...transform(...rest))
    return result instanceof Error ? result : null
  })

  const start = async (config) => {
    if (closed) return new Error('audio: native engine is closed')
    if (started) return null
    const selected = is_object(config) ? config : (is_object(options.config) ? options.config : {})
    const result = await backend_call('init', JSON.stringify(native_config(selected)))
    if (result instanceof Error && result.code !== DXA.NO_LIB) return result
    started = true
    snapshot_cache = null
    stream_meta = new Map()
    virtual_endpoints.clear()
    virtual_defaults.sink = undefined
    virtual_defaults.source = undefined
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
    snapshot_cache = null
    stream_meta = new Map()
    virtual_endpoints.clear()
    virtual_defaults.sink = undefined
    virtual_defaults.source = undefined
    if (shm_pool !== null && shm_pool.available === true) await shm_pool.release_all()
    const closed_result = await backend_call('close')
    if (typeof backend.unload === 'function') {
      await Promise.resolve().then(() => backend.unload()).catch(the_error)
    }
    return closed_result instanceof Error ? closed_result : null
  }

  const virtual_kind_direction = (direction) => (direction === DXA.DIRECTION_CAPTURE ? 'source' : 'sink')

  const virtual_list = (direction) => {
    const kind = virtual_kind_direction(direction)
    return [...virtual_endpoints.values()]
      .filter((entry) => entry.kind === kind)
      .map((entry) => ({
        ...entry.endpoint,
        sample_spec: { ...entry.endpoint.sample_spec },
        channel_map: { ...entry.endpoint.channel_map, positions: [...entry.endpoint.channel_map.positions] },
        volume: [...entry.endpoint.volume],
        ports: entry.endpoint.ports.map((port) => ({ ...port })),
      }))
  }

  const virtual_find = (id) => virtual_endpoints.get(Number(id)) ?? null

  const virtual_name_exists = (name) => [...virtual_endpoints.values()]
    .some((entry) => entry.endpoint.name === name)
  const virtual_by_name = (kind, name) =>
    [...virtual_endpoints.values()]
      .find((entry) => entry.kind === kind && entry.endpoint.name === name) ?? null

  const devices_for = (snapshot, direction) => [
    ...snapshot_devices(snapshot)
      .filter((device) => device.direction === direction)
      .map((device) => endpoint_from_device(device, snapshot)),
    ...virtual_list(direction),
  ]

  const set_default = guard(async (name, source) => {
    const is_source = source === true
    const slot = is_source ? 'source' : 'sink'
    const target = name === null || name === undefined || name === '@NONE@' ? '' : String(name)
    if (target !== '') {
      const snapshot = await refresh()
      if (snapshot instanceof Error) return snapshot
      const direction = is_source ? DXA.DIRECTION_CAPTURE : DXA.DIRECTION_PLAYBACK
      const found = snapshot_devices(snapshot).some((device) =>
        device.direction === direction && (device.name === target || device.hw === target))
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
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    const device = snapshot_devices(snapshot).find((entry) => Number(entry.id) === sid)
    if (device !== undefined) {
      const count = Number.isInteger(channels) ? channels : raw_channels(device.channels, 2)
      const values = volume_values(linear, count)
      if (values instanceof Error) return values
      const result = await backend_call('set_volume', sid, values, count)
      return result instanceof Error ? result : null
    }
    if (stream_meta.has(sid)) return stream_set_volume(sid, linear, channels)
    return new Error('audio: engine object not found')
  })

  const set_mute = guard(async (id, mute) => {
    const sid = Number(id)
    const virtual = virtual_find(sid)
    if (virtual !== null) {
      virtual.endpoint.mute = mute === true
      return null
    }
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    const device = snapshot_devices(snapshot).find((entry) => Number(entry.id) === sid)
    if (device !== undefined) {
      const result = await backend_call('set_mute', sid, mute === true)
      return result instanceof Error ? result : null
    }
    if (stream_meta.has(sid)) return stream_set_mute(sid, mute)
    return new Error('audio: engine object not found')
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
      description: typeof request.description === 'string' && request.description !== ''
        ? request.description
        : name,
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
    const endpoint = virtual_endpoints.get(Number(id)) ?? null
    if (endpoint === null) return new Error('audio: endpoint not found')
    virtual_endpoints.delete(Number(id))
    if (virtual_defaults[endpoint.kind] === endpoint.endpoint.name) {
      virtual_defaults[endpoint.kind] = undefined
    }
    return null
  })

  const devices = guard(async () => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    return snapshot_devices(snapshot).map(devices_field)
  })

  const sinks = guard(async () => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    return devices_for(snapshot, DXA.DIRECTION_PLAYBACK)
  })

  const sources = guard(async () => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    return devices_for(snapshot, DXA.DIRECTION_CAPTURE)
  })

  const streams = guard(async () => {
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    return snapshot_streams(snapshot).map((raw) =>
      stream_from_native(raw, snapshot, stream_meta.get(Number(raw.id)) ?? null))
  })

  const snapshot = guard(async () => {
    const raw = await refresh()
    if (raw instanceof Error) return raw
    const sink_list = devices_for(raw, DXA.DIRECTION_PLAYBACK)
    const source_list = devices_for(raw, DXA.DIRECTION_CAPTURE)
    const stream_list = snapshot_streams(raw).map((entry) =>
      stream_from_native(entry, raw, stream_meta.get(Number(entry.id)) ?? null))
    return {
      sink: virtual_defaults.sink !== undefined
        ? virtual_defaults.sink
        : (typeof raw.default_sink === 'string' ? raw.default_sink : ''),
      source: virtual_defaults.source !== undefined
        ? virtual_defaults.source
        : (typeof raw.default_source === 'string' ? raw.default_source : ''),
      levels: levels_from_snapshot(raw),
      devices: snapshot_devices(raw).map(devices_field),
      nodes: [
        ...sink_list.map((entry) => snapshot_node(entry, 'Audio/Sink')),
        ...source_list.map((entry) => snapshot_node(entry, 'Audio/Source')),
        ...stream_list.map((entry) => stream_node(entry)),
      ],
      status: typeof raw.status === 'string' ? raw.status : '',
      error: typeof raw.error === 'string' ? raw.error : '',
      alsa: raw.alsa === true,
      xruns: Number.isFinite(Number(raw.xruns)) ? Number(raw.xruns) : 0,
      underruns: Number.isFinite(Number(raw.underruns)) ? Number(raw.underruns) : 0,
      overflows: Number.isFinite(Number(raw.overflows)) ? Number(raw.overflows) : 0,
      latency_us: Number.isFinite(Number(raw.latency_us)) ? Number(raw.latency_us) : 0,
      realtime: raw.realtime === true,
      mlocked: raw.mlocked === true,
      resampled: Number.isFinite(Number(raw.resampled)) ? Number(raw.resampled) : 0,
      version: Number.isFinite(Number(raw.version)) ? Number(raw.version) : 0,
    }
  })

  const levels = guard(async () => {
    const value = await backend_call('levels')
    if (value instanceof Error) return value
    if (!Array.isArray(value) || value.length < 4) return new Error('audio: audio levels unavailable')
    const number = (index) => {
      const parsed = Number(value[index])
      return Number.isFinite(parsed) ? parsed : 0
    }
    return { sink: [number(0), number(1)], source: [number(2), number(3)] }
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
    if (list instanceof Error) return list
    return list.length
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

  const stream_push = guard(async (id, bytes) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    if (!(bytes instanceof Uint8Array)) return new Error('audio: stream push expects bytes')
    const frames = Math.floor(bytes.length / meta.frame_size)
    if (frames <= 0) {
      return {
        accepted: 0,
        dropped: bytes.length,
        overflow: bytes.length > 0,
        queued_bytes: await queued_bytes_of(sid, meta),
      }
    }
    const aligned = frames * meta.frame_size
    const moved = await backend_call('stream_push', sid, bytes.subarray(0, aligned), frames)
    if (moved instanceof Error) return moved
    const count = Number.isFinite(Number(moved)) ? Math.max(0, Math.min(frames, Number(moved))) : 0
    const accepted = count * meta.frame_size
    const dropped = bytes.length - accepted
    return {
      accepted,
      dropped,
      overflow: dropped > 0,
      queued_bytes: await queued_bytes_of(sid, meta),
    }
  })

  const stream_pull = guard(async (id, max_bytes = 0) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    if (!Number.isInteger(max_bytes) || max_bytes < 0) return new Error('audio: invalid pull size')
    const frames = Math.floor(max_bytes / meta.frame_size)
    if (frames <= 0) return new Uint8Array(0)
    const pulled = await backend_call('stream_pull', sid, frames, meta.frame_size)
    if (pulled instanceof Error) return pulled
    return pulled instanceof Uint8Array ? pulled : new Uint8Array(0)
  })

  const stream_latency = guard(async (id) => {
    const sid = Number(id)
    if (stream_lookup(sid) === null) return missing_stream()
    const value = await backend_call('stream_latency', sid)
    if (value instanceof Error) return value
    return Number.isFinite(Number(value)) ? Number(value) : new Error('audio: invalid stream latency')
  })

  const stream_position = guard(async (id) => {
    const sid = Number(id)
    if (stream_lookup(sid) === null) return missing_stream()
    const value = await backend_call('stream_position', sid)
    if (value instanceof Error) return value
    return Number.isFinite(Number(value)) ? Number(value) : new Error('audio: invalid stream position')
  })

  const stream_status = guard(async (id) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    const snapshot = await refresh()
    if (snapshot instanceof Error) return snapshot
    const raw = snapshot_streams(snapshot).find((entry) => Number(entry.id) === sid)
    return raw === undefined ? missing_stream() : stream_from_native(raw, snapshot, meta)
  })

  const stream_attach_memfd = guard(async (id, file_descriptor, size) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    if (!Number.isInteger(file_descriptor) || file_descriptor < 0) return new Error('audio: invalid fd')
    if (!Number.isInteger(size) || size <= 0) return new Error('audio: invalid memfd size')
    const result = await backend_call('stream_attach_memfd', sid, file_descriptor, size)
    if (result instanceof Error) return result
    meta.capacity_bytes = size
    const frames = Math.floor(size / meta.frame_size)
    if (frames > 0) meta.ring_frames = frames
    return null
  })

  const stream_buffer_attr = guard(async (id, attr) => {
    const sid = Number(id)
    const meta = stream_lookup(sid)
    if (meta === null) return missing_stream()
    const maxlength = attr?.maxlength
    if (!Number.isInteger(maxlength) || maxlength <= 0) return new Error('audio: invalid buffer attr')
    const frames = Math.max(1, Math.floor(maxlength / meta.frame_size))
    if (frames > 262144) return new Error('audio: stream ring too large')
    meta.ring_frames = frames
    meta.capacity_bytes = frames * meta.frame_size
    return null
  })

  const create_shm = async (size) => {
    if (shm_pool === null || !shm_pool.available) return new Error('audio: native shm is unavailable')
    return shm_pool.create_shm(size)
  }

  const stream_push_shm = guard(async (id, info) => {
    if (shm_pool === null || !shm_pool.available) return new Error('audio: native shm is unavailable')
    const bytes = await shm_pool.read(info)
    if (bytes instanceof Error) return bytes
    return stream_push(id, bytes)
  })

  const release_shm = async (shm_id) => {
    if (shm_pool === null || !shm_pool.available) return new Error('audio: native shm is unavailable')
    return shm_pool.release_shm(shm_id)
  }

  const rescan = guard(async () => command(backend_call('rescan')))
  const reconcile = guard(async () => command(backend_call('reconcile')))

  return {
    kind: 'native',
    memfd: shm_pool !== null && shm_pool.available === true,
    ...(shm_pool !== null && shm_pool.available === true
      ? { create_shm, stream_push_shm, release_shm }
      : {}),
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
    stream_create,
    stream_destroy: guard(async (id) => destroy_stream(Number(id))),
    stream_push,
    stream_pull,
    stream_cork: stream_lifecycle('stream_cork', (corked) => [corked === true]),
    stream_flush: stream_lifecycle('stream_flush'),
    stream_drain: stream_lifecycle('stream_drain'),
    stream_start: stream_lifecycle('stream_start'),
    stream_set_target,
    stream_set_volume,
    stream_set_mute,
    stream_latency,
    stream_position,
    stream_status,
    stream_attach_memfd,
    stream_buffer_attr,
    add_endpoint,
    remove_endpoint,
  }
}

export const create_native_engine = async (options = {}) => {
  const backend = options.backend ?? await open_audio_backend(options).catch(the_error)
  if (backend instanceof Error) return backend
  if (!is_object(backend) || typeof backend.init !== 'function' || typeof backend.snapshot !== 'function') {
    return new Error('audio: native backend is unavailable')
  }
  const shim = options.shim !== undefined
    ? options.shim
    : (options.backend === undefined && options.shm !== false ? await load_shim().catch(the_error) : null)
  const shm_pool = create_native_shm(shim instanceof Error ? null : shim)
  return create_engine_adapter(backend, options, shm_pool)
}
