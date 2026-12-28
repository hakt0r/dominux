import { SAMPLE_FLOAT32LE } from './pulse/constants.js'
import { sample_width, valid_sample_spec } from './pulse/sample.js'
import {
  clone_device,
  clone_map,
  clone_spec,
  clone_volume,
  DEFAULT_DEVICE,
  DEFAULT_SINK,
  DEFAULT_SOURCE,
  normalize_endpoint,
  snapshot_node,
  stream_node,
  stream_status,
} from './engine_model.js'
const queue_bytes = (stream, bytes) => {
  if (bytes.length === 0) return
  stream.queue.push(bytes.slice())
  stream.queued_bytes += bytes.length
}
const pop_bytes = (stream, limit) => {
  if (stream.queued_bytes === 0) return new Uint8Array(0)
  const take = Math.min(limit, stream.queued_bytes)
  const out = new Uint8Array(take)
  let at = 0
  while (at < take && stream.queue.length > 0) {
    const head = stream.queue[0]
    const part = Math.min(head.length, take - at)
    out.set(head.subarray(0, part), at)
    at += part
    if (part >= head.length) stream.queue.shift()
    else stream.queue[0] = head.subarray(part)
  }
  stream.queued_bytes -= take
  return out
}
const clear_queue = (stream) => {
  stream.queue = []
  stream.queued_bytes = 0
}
const clone_endpoint = (record) => ({
  ...record,
  sample_spec: clone_spec(record.sample_spec),
  channel_map: clone_map(record.channel_map),
  volume: [...record.volume],
  ports: record.ports.map((port) => ({ ...port })),
})
export const create_fake_engine = (options = {}) => {
  const build = (list, fallback, normalize) =>
    new Map(list.map((record) => {
      const normalized = normalize(record, fallback)
      return [normalized.id, normalized]
    }))
  const sinks = build(options.sinks ?? [DEFAULT_SINK], DEFAULT_SINK, normalize_endpoint)
  const sources = build(options.sources ?? [DEFAULT_SOURCE], DEFAULT_SOURCE, normalize_endpoint)
  const devices = new Map((options.devices ?? [DEFAULT_DEVICE]).map((record) => {
    const normalized = clone_device(record)
    return [normalized.id, normalized]
  }))
  const streams = new Map()
  const shm_pools = new Map()
  const levels_value = options.levels ?? { sink: [0, 0], source: [0, 0] }
  let default_sink = options.default_sink ?? [...sinks.values()][0]?.name ?? null
  let default_source = options.default_source ?? [...sources.values()][0]?.name ?? null
  let next_stream_id = options.next_stream_id ?? 100
  let next_shm_id = 1
  let next_fd = 40
  let version = 0
  let next_endpoint_id = Math.max(0, ...[...sinks.keys(), ...sources.keys()]) + 1
  const bump = () => {
    version += 1
    return version
  }
  const find_endpoint = (id) => sinks.get(id) ?? sources.get(id) ?? null
  const find_stream = (id) => streams.get(id) ?? null
  const endpoint_by_name = (map, name) => [...map.values()].find((entry) => entry.name === name) ?? null
  const endpoint_list = (map) => [...map.values()].map(clone_endpoint)
  const set_stream_volume = (id, linear, channels = null) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    stream.volume = clone_volume(linear, channels ?? stream.channels)
    bump()
    return null
  }
  const set_stream_mute = (id, mute) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    stream.mute = mute === true
    bump()
    return null
  }
  const set_volume = (id, linear, channels = null) => {
    const endpoint = find_endpoint(id)
    if (endpoint === null) {
      const stream = find_stream(id)
      if (stream === null) return new Error('audio: engine object not found')
      return set_stream_volume(id, linear, channels ?? stream.channels)
    }
    endpoint.volume = clone_volume(linear, channels ?? endpoint.sample_spec.channels)
    bump()
    return null
  }
  const set_mute = (id, mute) => {
    const endpoint = find_endpoint(id)
    if (endpoint === null) {
      if (find_stream(id) === null) return new Error('audio: engine object not found')
      return set_stream_mute(id, mute)
    }
    endpoint.mute = mute === true
    bump()
    return null
  }
  const set_default = (name, source) => {
    if (name === null || name === undefined || name === '@NONE@') {
      if (source === true) default_source = null
      else default_sink = null
      bump()
      return null
    }
    const registry = source === true ? sources : sinks
    if (endpoint_by_name(registry, name) === null) {
      return new Error(source === true ? 'audio: no such source' : 'audio: no such sink')
    }
    if (source === true) default_source = name
    else default_sink = name
    bump()
    return null
  }
  const stream_create = (request = {}) => {
    const spec = {
      format: request.format ?? SAMPLE_FLOAT32LE,
      channels: request.channels ?? 2,
      rate: request.rate ?? 48000,
    }
    if (!valid_sample_spec(spec)) return new Error('audio: invalid stream sample spec')
    const direction = request.direction === 'record' ? 'record' : 'playback'
    const frame_size = sample_width(spec.format) * spec.channels
    if (!Number.isInteger(frame_size) || frame_size <= 0) return new Error('audio: invalid stream frame size')
    const ring_frames = Number.isInteger(request.ring_frames) && request.ring_frames > 0 ? request.ring_frames : 1024
    const id = next_stream_id
    next_stream_id += 1
    const stream = {
      id,
      direction,
      format: spec.format,
      channels: spec.channels,
      rate: spec.rate,
      frame_size,
      ring_frames,
      capacity_bytes: ring_frames * frame_size,
      queue: [],
      queued_bytes: 0,
      position_frames: 0,
      corked: request.corked === true,
      started: false,
      running: true,
      draining: false,
      target: request.target ?? null,
      name: request.name ?? `${direction}-${id}`,
      description: request.description ?? request.media ?? '',
      media: request.media ?? '',
      app: request.app ?? '',
      client: request.client ?? null,
      device: request.device ?? 10,
      volume: clone_volume(request.volume ?? 1, spec.channels),
      mute: request.mute === true,
      latency_base_usec: Number.isInteger(request.latency) ? request.latency : 20000,
    }
    streams.set(id, stream)
    bump()
    return { id, frame_size, rate: stream.rate, channels: stream.channels, capacity_bytes: stream.capacity_bytes }
  }
  const stream_push = (id, bytes) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    if (!(bytes instanceof Uint8Array)) return new Error('audio: stream push expects bytes')
    const room = Math.max(0, stream.capacity_bytes - stream.queued_bytes)
    const accepted = Math.min(bytes.length, room)
    const dropped = bytes.length - accepted
    queue_bytes(stream, bytes.subarray(0, accepted))
    bump()
    return { accepted, dropped, overflow: dropped > 0, queued_bytes: stream.queued_bytes }
  }
  const stream_pull = (id, max_bytes = 0) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    if (!Number.isInteger(max_bytes) || max_bytes < 0) return new Error('audio: invalid pull size')
    const aligned = Math.floor(max_bytes / stream.frame_size) * stream.frame_size
    if (stream.queued_bytes > 0) {
      const bytes = pop_bytes(stream, aligned)
      bump()
      return bytes
    }
    if (stream.direction !== 'record' || aligned === 0) return new Uint8Array(0)
    return new Uint8Array(aligned)
  }
  const stream_latency = (id) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    const frames = stream.queued_bytes / stream.frame_size
    return stream.latency_base_usec + Math.round((frames * 1_000_000) / stream.rate)
  }
  const stream_control = (apply) => (id, ...args) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    apply(stream, ...args)
    bump()
    return null
  }
  const stream_cork = stream_control((stream, corked) => {
    stream.corked = corked === true
  })
  const stream_flush = stream_control((stream) => clear_queue(stream))
  const stream_drain = stream_control((stream) => {
    stream.draining = true
  })
  const stream_start = stream_control((stream) => {
    stream.started = true
    stream.running = true
  })
  const stream_set_target = stream_control((stream, target) => {
    stream.target = target
  })
  const stream_attach_memfd = (id, fd, size) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    if (!Number.isInteger(fd) || fd < 0) return new Error('audio: invalid fd')
    stream.memfd = { fd, size }
    bump()
    return null
  }
  const stream_buffer_attr = (id, attr) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    const maxlength = attr?.maxlength
    if (!Number.isInteger(maxlength) || maxlength <= 0) return new Error('audio: invalid buffer attr')
    const frames = Math.max(1, Math.floor(maxlength / stream.frame_size))
    stream.ring_frames = frames
    stream.capacity_bytes = frames * stream.frame_size
    bump()
    return null
  }
  const add_endpoint = (kind, fields = {}) => {
    const source = kind === 'source'
    const map = source ? sources : sinks
    const id = Number.isInteger(fields.id) ? fields.id : next_endpoint_id
    if (fields.id === undefined) next_endpoint_id += 1
    if (map.has(id)) return new Error('audio: endpoint id already exists')
    const record = normalize_endpoint({ ...fields, id }, source ? DEFAULT_SOURCE : DEFAULT_SINK)
    map.set(id, record)
    bump()
    return clone_endpoint(record)
  }
  const remove_endpoint = (id) => {
    if (sinks.delete(id) || sources.delete(id)) {
      bump()
      return null
    }
    return new Error('audio: engine object not found')
  }
  const release_shm = (shm_id) => {
    if (!shm_pools.has(shm_id)) return new Error('audio: unknown shm id')
    shm_pools.delete(shm_id)
    return null
  }
  const create_shm = (size = 65536) => {
    const shm_id = next_shm_id
    next_shm_id += 1
    const fd = next_fd
    next_fd += 1
    const buffer = new Uint8Array(size)
    shm_pools.set(shm_id, { shm_id, fd, size, buffer })
    return { shm_id, fd, size, buffer }
  }
  const stream_push_shm = (id, info) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    const pool = shm_pools.get(info?.shm_id)
    if (pool === undefined) return new Error('audio: unknown shm id')
    const start = info.index ?? 0
    const length = info.length ?? 0
    if (start < 0 || length < 0 || start + length > pool.size) return new Error('audio: shm range out of bounds')
    return stream_push(id, pool.buffer.subarray(start, start + length))
  }
  const advance = (id, frames) => {
    const stream = find_stream(id)
    if (stream === null) return new Error('audio: stream not found')
    const requested_bytes = Math.max(0, Math.trunc(frames) * stream.frame_size)
    const consumed = pop_bytes(stream, Math.min(requested_bytes, stream.queued_bytes))
    const consumed_frames = Math.floor(consumed.length / stream.frame_size)
    stream.position_frames += consumed_frames
    const underrun = consumed.length < requested_bytes
    if (underrun) stream.underrun_count = (stream.underrun_count ?? 0) + 1
    bump()
    return { consumed_frames, underrun, queued_bytes: stream.queued_bytes, position_frames: stream.position_frames }
  }
  const set_profile = (id, profile) => {
    const device = devices.get(id)
    if (device === undefined) return new Error('audio: device not found')
    const known = device.profiles.length === 0 || device.profiles.some((entry) => entry.index === profile)
    if (!known) return new Error('audio: unknown profile')
    device.profile = profile
    bump()
    return null
  }
  const set_port = (id, direction, port) => {
    const device = devices.get(id)
    if (device === undefined) return new Error('audio: device not found')
    const match = device.ports.find((entry) => entry.index === port && entry.direction === direction)
    if (match === undefined) return new Error('audio: unknown port')
    for (const entry of device.ports) if (entry.direction === direction) entry.active = entry === match
    bump()
    return null
  }
  const set_suspend = (id, suspend) => {
    const endpoint = find_endpoint(id)
    if (endpoint === null) return new Error('audio: engine object not found')
    endpoint.state = suspend === true ? 1 : 3
    bump()
    return null
  }
  const snapshot = () => ({
    sink: default_sink ?? '',
    source: default_source ?? '',
    levels: { sink: [...levels_value.sink], source: [...levels_value.source] },
    devices: [...devices.values()].map(clone_device),
    nodes: [
      ...[...sinks.values()].map((entry) => snapshot_node(entry, 'Audio/Sink')),
      ...[...sources.values()].map((entry) => snapshot_node(entry, 'Audio/Source')),
      ...[...streams.values()].map(stream_node),
    ],
  })
  return {
    kind: 'fake',
    start: () => null,
    stop: () => null,
    fd: () => -1,
    dispatch: () => 0,
    events: () => [],
    version: () => version,
    devices: () => [...devices.values()].map(clone_device),
    sinks: () => endpoint_list(sinks),
    sources: () => endpoint_list(sources),
    streams: () => [...streams.values()].map(stream_status),
    levels: () => ({ sink: [...levels_value.sink], source: [...levels_value.source] }),
    snapshot,
    set_default,
    set_volume,
    set_mute,
    set_profile,
    set_port,
    suspend: set_suspend,
    stream_create,
    stream_destroy: (id) => {
      if (!streams.has(id)) return new Error('audio: stream not found')
      streams.delete(id)
      bump()
      return null
    },
    stream_push,
    stream_push_shm,
    stream_pull,
    stream_cork,
    stream_flush,
    stream_drain,
    stream_start,
    stream_set_target,
    stream_set_volume: set_stream_volume,
    stream_set_mute: set_stream_mute,
    stream_latency,
    stream_position: (id) => {
      const stream = find_stream(id)
      return stream === null ? new Error('audio: stream not found') : stream.position_frames
    },
    stream_attach_memfd,
    stream_buffer_attr,
    add_endpoint,
    remove_endpoint,
    release_shm,
    stream_status: (id) => {
      const stream = find_stream(id)
      return stream === null ? new Error('audio: stream not found') : stream_status(stream)
    },
    create_shm,
    advance,
  }
}
