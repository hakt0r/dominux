import { DXBT } from '../../../backend/bt.js'
import { resolve_audio, resolve_sound_bridge } from './audio_bridge.js'

export const SOUND_FORMAT = 'S16LE'
export const VOLUME_MAX = 127
export const MILLI_MAX = 1000
export const SOUND_DIRECTIONS = Object.freeze(['playback', 'capture'])
export const SOUND_MEDIA_CLASSES = Object.freeze(['Audio/Sink', 'Audio/Source'])
export const SOUND_RATES = Object.freeze([8000, 16000, 44100, 48000])

const the_error = (error) => error
let next_ring_fd = 100

export const clamp_volume = (value) => {
  const number = Math.round(Number(value))
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(VOLUME_MAX, number))
}

export const volume_to_milli = (volume) => Math.round((clamp_volume(volume) / VOLUME_MAX) * MILLI_MAX)

export const milli_to_volume = (milli) => {
  const number = Math.round(Number(milli))
  if (!Number.isFinite(number)) return 0
  const clamped = Math.max(0, Math.min(MILLI_MAX, number))
  return Math.round((clamped / MILLI_MAX) * VOLUME_MAX)
}

export const create_pcm_ring = ({ bytes = 16384, fd = null, buffer: shared = null } = {}) => {
  const capacity = shared instanceof Uint8Array ? shared.length : bytes
  if (!Number.isInteger(capacity) || capacity <= 0) return new Error('sound: invalid ring size')
  const buffer = shared instanceof Uint8Array ? shared : new Uint8Array(capacity)
  const ring_fd = Number.isInteger(fd) ? fd : next_ring_fd++
  let readPos = 0
  let writePos = 0
  let overflow = 0

  const used = () => writePos - readPos
  const readable = () => used()
  const writable = () => capacity - used()

  const write = (input) => {
    const data = input instanceof Uint8Array ? input : Uint8Array.from(input ?? [])
    const room = writable()
    const accepted = Math.min(data.length, room)
    let offset = 0
    let at = writePos % capacity
    while (offset < accepted) {
      const chunk = Math.min(capacity - at, accepted - offset)
      buffer.set(data.subarray(offset, offset + chunk), at)
      offset += chunk
      at = (at + chunk) % capacity
    }
    writePos += accepted
    const dropped = data.length - accepted
    if (dropped > 0) overflow += dropped
    return { accepted, dropped, overflow: dropped > 0 }
  }

  const read = (maxBytes) => {
    const limit = Math.max(0, Math.floor(Number(maxBytes) || 0))
    const available = Math.min(used(), limit)
    if (available <= 0) return new Uint8Array(0)
    const out = new Uint8Array(available)
    let offset = 0
    let at = readPos % capacity
    while (offset < available) {
      const chunk = Math.min(capacity - at, available - offset)
      out.set(buffer.subarray(at, at + chunk), offset)
      offset += chunk
      at = (at + chunk) % capacity
    }
    readPos += available
    return out
  }

  const reset = () => {
    readPos = 0
    writePos = 0
    overflow = 0
  }

  return {
    fd: ring_fd,
    bytes: capacity,
    capacityBytes: capacity,
    buffer,
    write,
    read,
    peek: (maxBytes) => {
      const saved = readPos
      const value = read(maxBytes)
      readPos = saved
      return value
    },
    readable,
    writable,
    used,
    overflow: () => overflow,
    reset,
    snapshot: () => ({ fd: ring_fd, bytes: capacity, used: used(), overflow }),
  }
}

const sound_method = (sound, names) => {
  for (const name of names) if (typeof sound?.[name] === 'function') return sound[name].bind(sound)
  return null
}

export const create_sound_bridge = ({ sound = null } = {}) => {
  const target = resolve_sound_bridge(sound)
  const register = sound_method(target, ['register_endpoint', 'registerEndpoint', 'create_endpoint', 'createEndpoint', 'create_stream'])
  const unregister = sound_method(target, ['unregister_endpoint', 'unregisterEndpoint', 'destroy_endpoint', 'close_stream', 'destroy_stream'])
  const set_volume = sound_method(target, ['set_endpoint_volume', 'setEndpointVolume', 'set_stream_volume', 'set_volume'])

  const available = () => target !== null && target !== undefined && register !== null

  const call_register = async (record) => {
    if (!available()) {
      const error = new Error('sound: no sound server available')
      error.code = DXBT.UNSUPPORTED
      error.name = 'NoSound'
      return error
    }
    const result = await Promise.resolve().then(() => register(record)).catch(the_error)
    return result instanceof Error ? result : (result ?? null)
  }

  const call_unregister = async (record, result = null) => {
    if (unregister === null) return null
    const value = await Promise.resolve().then(() => unregister(record, result)).catch(the_error)
    return value instanceof Error ? value : null
  }

  const call_volume = async (record, milli, volume) => {
    if (set_volume === null) return null
    const value = await Promise.resolve().then(() => set_volume(record, milli, volume)).catch(the_error)
    return value instanceof Error ? value : null
  }

  return {
    sound: target,
    available,
    register: call_register,
    unregister: call_unregister,
    set_volume: call_volume,
  }
}

export const role_sound_contract = (role, device = '') => {
  if (role === 'source') {
    return {
      direction: 'playback',
      mediaClass: 'Audio/Sink',
      nodeName: `bluez_sink.a2dp_source.${String(device).toLowerCase().replace(/:/g, '_')}`,
    }
  }
  return {
    direction: 'capture',
    mediaClass: 'Audio/Source',
    nodeName: `bluez_source.a2dp_sink.${String(device).toLowerCase().replace(/:/g, '_')}`,
  }
}

export const create_sound_endpoint = async ({
  sound = null,
  role = 'source',
  direction = null,
  mediaClass = null,
  rate = 44100,
  channels = 2,
  ringBytes = 16384,
  ringFd = null,
  ring = null,
  nodeName = null,
  properties = {},
  device = '',
  id = 0,
} = {}) => {
  const contract = role_sound_contract(role, device)
  const chosen_direction = direction ?? contract.direction
  const chosen_class = mediaClass ?? contract.mediaClass
  if (!SOUND_DIRECTIONS.includes(chosen_direction)) return new Error('sound: invalid direction')
  if (!SOUND_MEDIA_CLASSES.includes(chosen_class)) return new Error('sound: invalid media class')
  if (!SOUND_RATES.includes(Number(rate))) return new Error('sound: unsupported rate')
  if (!Number.isInteger(channels) || channels < 1 || channels > 2) return new Error('sound: unsupported channel count')
  let created = null
  const ring_host = typeof sound?.create_ring === 'function' ? sound : resolve_audio(sound)
  if (ring === null && typeof ring_host?.create_ring === 'function') {
    const supplied = await Promise.resolve()
      .then(() => ring_host.create_ring({ bytes: ringBytes, fd: ringFd }))
      .catch(the_error)
    if (supplied instanceof Error) return supplied
    if (supplied instanceof Uint8Array) created = { buffer: supplied }
    else if (supplied?.buffer instanceof Uint8Array) created = { buffer: supplied.buffer, fd: supplied.fd, bytes: supplied.bytes }
  }
  const pcm_ring = ring ?? create_pcm_ring({
    bytes: created?.bytes ?? ringBytes,
    fd: created?.fd ?? ringFd ?? id,
    buffer: created?.buffer ?? null,
  })
  if (pcm_ring instanceof Error) return pcm_ring
  const record = {
    direction: chosen_direction,
    mediaClass: chosen_class,
    format: SOUND_FORMAT,
    rate: Number(rate),
    channels,
    ringFd: pcm_ring.fd,
    ringBytes: pcm_ring.bytes,
    nodeName: nodeName ?? contract.nodeName ?? `dominux_bt_${chosen_direction}_${id}`,
    properties: { ...properties },
  }
  const bridge = create_sound_bridge({ sound })
  const registered = await bridge.register(record)
  if (registered instanceof Error) return registered
  if (Number.isInteger(registered?.ringFd)) {
    record.ringFd = registered.ringFd
    pcm_ring.fd = registered.ringFd
  }
  if (Number.isInteger(registered?.ringBytes)) record.ringBytes = registered.ringBytes
  const endpoint = {
    id,
    role,
    record,
    ring: registered?.ring instanceof Uint8Array
      ? create_pcm_ring({ fd: record.ringFd, buffer: registered.ring })
      : pcm_ring,
    result: registered,
    bridge,
    volume: 0,
    milli: 0,
    active: true,
  }
  return endpoint
}

export const set_sound_endpoint_volume = async (endpoint, volume) => {
  if (endpoint === null || typeof endpoint !== 'object') return new Error('sound: no endpoint')
  const clamped = clamp_volume(volume)
  const milli = volume_to_milli(clamped)
  endpoint.volume = clamped
  endpoint.milli = milli
  const result = await endpoint.bridge.set_volume(endpoint.record, milli, clamped)
  return result instanceof Error ? result : null
}

export const release_sound_endpoint = async (endpoint) => {
  if (endpoint === null || typeof endpoint !== 'object') return null
  if (endpoint.active === false) return null
  endpoint.active = false
  const result = await endpoint.bridge.unregister(endpoint.record, endpoint.result)
  return result instanceof Error ? result : null
}


