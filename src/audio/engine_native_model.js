import { DXA } from '../backend/audio.js'
import { finite, is_object } from './guards.js'
import { parse_json } from './errors.js'
import {
  CHANNEL_POSITION_FRONT_CENTER,
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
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
const DXA_FORMAT_S24_32LE = 4
export const PULSE_TO_DXA_FORMAT = Object.freeze({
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
const DXA_TO_DIRECTION = Object.freeze({ [DXA.DIRECTION_PLAYBACK]: 'playback', [DXA.DIRECTION_CAPTURE]: 'record' })
export const DIRECTION_TO_DXA = Object.freeze({ playback: DXA.DIRECTION_PLAYBACK, record: DXA.DIRECTION_CAPTURE })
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
export const native_config = (config) => ({
  sample_rate: is_object(config) && Number.isInteger(config.sample_rate) ? config.sample_rate : 48000,
  latency_preset: is_object(config) && typeof config.latency_preset === 'string' ? config.latency_preset : 'normal',
  flat_volumes: is_object(config) && config.flat_volumes === true,
  suspend_timeout_ms: is_object(config) && Number.isInteger(config.suspend_timeout_ms)
    ? config.suspend_timeout_ms
    : 5000,
  mlock: is_object(config) && config.mlock === true,
  pro_audio: is_object(config) && config.pro_audio === true,
})
export const parse_snapshot = (text) => {
  if (typeof text !== 'string') return new Error('audio: native snapshot must be JSON text')
  const parsed = parse_json(text)
  if (parsed instanceof Error) return new Error(`audio: invalid native snapshot JSON: ${parsed.message}`)
  return is_object(parsed) ? parsed : new Error('audio: invalid native snapshot')
}
export const raw_channels = (value, fallback = 2) => {
  const count = Number(value)
  return Number.isInteger(count) && count >= 1 && count <= DXA.MAX_CHANNELS ? count : fallback
}
export const channel_map_for = (channels) => {
  const count = raw_channels(channels)
  return count === 1
    ? { channels: 1, positions: [CHANNEL_POSITION_MONO] }
    : { channels: count, positions: CHANNEL_POSITIONS.slice(0, count) }
}
export const volume_values = (linear, channels) => {
  const count = Number(channels)
  if (!Number.isInteger(count) || count < 1 || count > DXA.MAX_CHANNELS) {
    return new Error('audio: invalid volume channels')
  }
  const source = Array.isArray(linear) ? linear : [linear]
  const values = []
  for (let index = 0; index < count; index += 1) {
    const value = Number(source[index] ?? source[0] ?? 1)
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) return new Error('audio: invalid volume value')
    values.push(value)
  }
  return values
}
export const snapshot_devices = (
  snapshot,
) => (Array.isArray(snapshot?.devices) ? snapshot.devices.filter(is_object) : [])
export const snapshot_streams = (
  snapshot,
) => (Array.isArray(snapshot?.streams) ? snapshot.streams.filter(is_object) : [])
const snapshot_rate = (snapshot) => {
  const rate = Number(snapshot?.config?.sample_rate)
  return Number.isInteger(rate) && rate > 0 ? rate : 48000
}
const snapshot_period = (snapshot) => {
  const frames = Number(snapshot?.config?.period_frames)
  return Number.isInteger(frames) && frames > 0 ? frames : 1024
}
const snapshot_latency = (snapshot) => Math.round((snapshot_period(snapshot) * 1_000_000) / snapshot_rate(snapshot))
export const pair_levels = (list) => {
  const source = Array.isArray(list) ? list : []
  const value = (index) => finite(source[index])
  return { sink: [value(0), value(1)], source: [value(2), value(3)] }
}
export const levels_from_snapshot = (snapshot) => pair_levels(snapshot?.levels)
const canonical_direction = (value) => {
  if (typeof value === 'string') return /output|out|playback/i.test(value) ? 1 : 0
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
  const capture = device_direction === DXA.DIRECTION_CAPTURE
  const name = typeof value.name === 'string' && value.name !== ''
    ? value.name
    : (capture ? '[In] Default' : '[Out] Default')
  const direction = canonical_direction(value.direction ?? (capture ? 0 : 1))
  return {
    index,
    direction,
    engine_direction: Number.isInteger(value.engine_direction) ? value.engine_direction : direction,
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
export const endpoint_from_device = (device, snapshot) => {
  const channels = raw_channels(device.channels, Array.isArray(device.volume) ? device.volume.length : 2)
  const volume = volume_values(device.volume, channels)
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
    volume: volume instanceof Error ? Array.from({ length: channels }, () => 1) : volume,
    mute: device.mute === true,
    latency: snapshot_latency(snapshot),
    state: device.suspended === true ? 1 : device.active === false ? 2 : 3,
    device: id,
    card: 0xffffffff,
    ports: [],
    active_port: null,
  }
}
export const devices_field = (device) => {
  const profile = Number.isInteger(device.profile) ? device.profile : 0
  const port = Number(device.port)
  const id = Number(device.id) || 0
  const legacy_ports = Number.isInteger(port) && port > 0
    ? [{
      index: port,
      direction: device.direction === DXA.DIRECTION_CAPTURE ? 0 : 1,
      device: id,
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
    id,
    name: typeof device.name === 'string' ? device.name : '',
    description: typeof device.description === 'string' && device.description !== ''
      ? device.description
      : String(device.name ?? ''),
    class: 'Audio/Device',
    formFactor: device.direction === DXA.DIRECTION_CAPTURE ? 'microphone' : 'speaker',
    profile,
    profiles: raw_profiles.map((entry, index) => native_profile(entry, index === 0 ? profile : index)),
    ports: raw_ports.map((entry, index) => native_port(entry, index, id, device.direction)),
  }
}
export const stream_from_native = (raw, snapshot, meta) => {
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
  const media = typeof info.media === 'string' ? info.media : ''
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
    target: typeof raw.target === 'string' && raw.target !== '' ? raw.target : null,
    name: typeof info.name === 'string' && info.name !== '' ? info.name : `${direction}-${id}`,
    media,
    description: typeof info.description === 'string' && info.description !== '' ? info.description : media,
    app: typeof info.app === 'string' ? info.app : '',
    client: info.client ?? null,
    device: Number.isInteger(info.device) ? info.device : 10,
    volume: volume instanceof Error ? Array.from({ length: channels }, () => 1) : volume,
    mute: raw.mute === true,
  }
}
