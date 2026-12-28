// engine_model — fake engine device defaults, normalization and snapshot helpers.

import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  SAMPLE_S16LE,
} from './pulse/constants.js'

export const DEFAULT_SINK = Object.freeze({
  id: 0,
  name: 'alsa_output.dummy.analog-stereo',
  description: 'Dummy Output',
  driver: 'dominux-audio',
  sample_spec: Object.freeze({ format: SAMPLE_S16LE, channels: 2, rate: 48000 }),
  channel_map: Object.freeze({
    channels: 2,
    positions: Object.freeze([CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT]),
  }),
  volume: Object.freeze([1, 1]),
  mute: false,
  latency: 20000,
  state: 3,
  device: 10,
  card: 0xffffffff,
  ports: Object.freeze([]),
  active_port: null,
})

export const DEFAULT_SOURCE = Object.freeze({
  id: 1,
  name: 'alsa_input.dummy.analog-stereo',
  description: 'Dummy Microphone',
  driver: 'dominux-audio',
  sample_spec: Object.freeze({ format: SAMPLE_S16LE, channels: 2, rate: 48000 }),
  channel_map: Object.freeze({
    channels: 2,
    positions: Object.freeze([CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT]),
  }),
  volume: Object.freeze([1, 1]),
  mute: false,
  latency: 20000,
  state: 3,
  device: 10,
  card: 0xffffffff,
  ports: Object.freeze([]),
  active_port: null,
})

export const DEFAULT_DEVICE = Object.freeze({
  id: 10,
  name: 'alsa_card.dummy',
  description: 'Dummy Card',
  class: 'Audio/Device',
  formFactor: 'speaker',
  profile: 1,
  profiles: Object.freeze([
    Object.freeze({ index: 0, name: 'off', description: 'Off', available: 2 }),
    Object.freeze({ index: 1, name: 'analog-stereo', description: 'Analog Stereo', available: 2 }),
  ]),
  ports: Object.freeze([]),
})

const the_error = (error) => error
export const clone_map = (map) => ({ channels: map.channels, positions: [...map.positions] })
export const clone_spec = (spec) => ({ format: spec.format, channels: spec.channels, rate: spec.rate })
export const clone_volume = (volume, channels) => {
  if (Array.isArray(volume)) return Array.from({ length: channels }, (_, index) => volume[index] ?? volume[0] ?? 1)
  const value = Number.isFinite(Number(volume)) ? Number(volume) : 1
  return Array.from({ length: channels }, () => value)
}
export const clone_device = (record) => ({
  id: record.id ?? 0,
  name: record.name ?? 'device',
  description: record.description ?? record.name ?? 'device',
  class: record.class ?? 'Audio/Device',
  formFactor: record.formFactor ?? 'speaker',
  profile: record.profile ?? 1,
  profiles: (record.profiles ?? []).map((entry) => ({ ...entry })),
  ports: (record.ports ?? []).map((entry) => ({ ...entry })),
})
export const normalize_endpoint = (record, fallback) => {
  const source = record ?? fallback
  const spec = clone_spec(source.sample_spec ?? fallback.sample_spec)
  const map = clone_map(source.channel_map ?? fallback.channel_map)
  return {
    ...source,
    id: source.id ?? fallback.id,
    name: source.name ?? fallback.name,
    description: source.description ?? fallback.description ?? source.name ?? fallback.name,
    driver: source.driver ?? fallback.driver,
    sample_spec: spec,
    channel_map: map,
    volume: clone_volume(source.volume ?? 1, spec.channels),
    mute: source.mute === true,
    latency: Number.isInteger(source.latency) ? source.latency : fallback.latency,
    state: source.state ?? fallback.state,
    device: source.device ?? fallback.device,
    card: source.card ?? fallback.card,
    ports: (source.ports ?? []).map((entry) => ({ ...entry })),
    active_port: source.active_port ?? null,
  }
}
const average = (values) => {
  if (!Array.isArray(values) || values.length === 0) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}
export const stream_status = (stream) => ({
  id: stream.id,
  direction: stream.direction,
  format: stream.format,
  rate: stream.rate,
  channels: stream.channels,
  frame_size: stream.frame_size,
  capacity_bytes: stream.capacity_bytes,
  queued_bytes: stream.queued_bytes,
  corked: stream.corked,
  started: stream.started,
  running: stream.running,
  draining: stream.draining,
  position_frames: stream.position_frames,
  target: stream.target,
  name: stream.name,
  media: stream.media,
  client: stream.client,
  volume: [...stream.volume],
  mute: stream.mute,
})

export const snapshot_node = (endpoint, klass) => ({
  id: endpoint.id,
  name: endpoint.name,
  description: endpoint.description,
  class: klass,
  app: '',
  media: '',
  volume: average(endpoint.volume),
  mute: endpoint.mute === true,
  channels: endpoint.sample_spec.channels,
  state: endpoint.state ?? 3,
  device: endpoint.device ?? 10,
})

export const stream_node = (stream) => {
  const app = typeof stream.app === 'string' ? stream.app : ''
  const media = stream.media ?? ''
  const klass = stream.direction === 'playback' ? 'Stream/Output/Audio' : 'Stream/Input/Audio'
  return {
    id: stream.id,
    name: stream.name ?? `${stream.direction}-${stream.id}`,
    description: stream.description ?? media ?? stream.name ?? '',
    class: klass,
    app,
    media,
    volume: average(stream.volume),
    mute: stream.mute === true,
    channels: stream.channels,
    state: stream.corked || stream.running === false ? 1 : 3,
    device: stream.device ?? 10,
  }
}

