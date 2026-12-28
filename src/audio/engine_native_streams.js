import { DXA } from '../backend/audio.js'
import { is_object } from './guards.js'
import { SAMPLE_FLOAT32LE } from './pulse/constants.js'
import { sample_width } from './pulse/sample.js'
import {
  DIRECTION_TO_DXA,
  PULSE_TO_DXA_FORMAT,
  snapshot_streams,
  stream_from_native,
  volume_values,
} from './engine_native_model.js'
export const create_stream_methods = (context) => {
  const { backend_call, guard, refresh, stream_meta, shm_pool } = context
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
  const destroy_stream = async (id) => {
    const result = await backend_call('stream_destroy', id)
    stream_meta.delete(Number(id))
    return result instanceof Error ? result : null
  }
  const apply_stream_options = async (id, meta, request) => {
    const steps = []
    if (meta.target !== null) steps.push(() => backend_call('stream_set_target', id, meta.target))
    if (request.volume !== undefined) {
      steps.push(() => backend_call('stream_set_volume', id, meta.volume, meta.channels))
    }
    if (meta.mute) steps.push(() => backend_call('stream_set_mute', id, true))
    for (const step of steps) {
      const result = await step()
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
    const rate = Number(request.rate ?? 48000)
    if (!Number.isInteger(rate) || rate < 8000 || rate > 192000) return new Error('audio: invalid stream rate')
    const ring_frames = Number.isInteger(request.ring_frames) && request.ring_frames > 0 ? request.ring_frames : 1024
    if (ring_frames > 262144) return new Error('audio: stream ring too large')
    const width = sample_width(format)
    if (!Number.isInteger(width) || width <= 0) return new Error('audio: invalid stream sample width')
    return {
      direction,
      format,
      dxa_format,
      channels: channel_value,
      rate,
      ring_frames,
      frame_size: width * channel_value,
    }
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
  const stream_lifecycle = (method, transform = () => []) =>
    guard(async (id, ...rest) => {
      const sid = Number(id)
      if (stream_lookup(sid) === null) return missing_stream()
      const result = await backend_call(method, sid, ...transform(...rest))
      return result instanceof Error ? result : null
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
    return { accepted, dropped, overflow: dropped > 0, queued_bytes: await queued_bytes_of(sid, meta) }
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
  const stream_metric = (method, label) =>
    guard(async (id) => {
      const sid = Number(id)
      if (stream_lookup(sid) === null) return missing_stream()
      const value = await backend_call(method, sid)
      if (value instanceof Error) return value
      return Number.isFinite(Number(value)) ? Number(value) : new Error(`audio: invalid stream ${label}`)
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
  const stream_push_shm = guard(async (id, info) => {
    if (shm_pool === null || !shm_pool.available) return new Error('audio: native shm is unavailable')
    const bytes = await shm_pool.read(info)
    return bytes instanceof Error ? bytes : stream_push(id, bytes)
  })
  return {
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
    stream_latency: stream_metric('stream_latency', 'latency'),
    stream_position: stream_metric('stream_position', 'position'),
    stream_status,
    stream_attach_memfd,
    stream_buffer_attr,
    stream_push_shm,
  }
}
