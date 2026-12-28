import { text_of } from '../value.js'
import { normalize_levels } from './state.js'
const SINK_NODE_BASE = 0
const SOURCE_NODE_BASE = 1000
const PLAYBACK_NODE_BASE = 2000
const RECORD_NODE_BASE = 3000
const STREAM_PREFIX = 'Stream/'
const STREAM_INPUT_CLASS = 'Stream/Input/Audio'
const record = (value) => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {})
const list_of = (value) => (Array.isArray(value) ? value : [])
const number_of = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const id_of = (value) => Math.max(0, Math.trunc(number_of(value)))
const direction_code = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  const text = text_of(value).toLowerCase()
  if (text === 'output' || text === 'out') return 1
  if (text === 'input' || text === 'in') return 0
  const parsed = Number(text)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}
const availability_code = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  const text = text_of(value).toLowerCase()
  if (text === 'yes' || text === 'available') return 2
  if (text === 'no' || text === 'unavailable') return 1
  const parsed = Number(text)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : 0
}
const adapt_profile = (raw) => {
  const value = record(raw)
  return {
    ...value,
    index: number_of(value.index),
    name: text_of(value.name),
    description: text_of(value.description),
    available: availability_code(value.available),
  }
}
const adapt_port = (raw) => {
  const value = record(raw)
  return {
    ...value,
    index: number_of(value.index),
    direction: direction_code(value.direction),
    device: number_of(value.device),
    name: text_of(value.name),
    description: text_of(value.description),
    available: availability_code(value.available),
    active: value.active === true,
  }
}
const adapt_device = (raw) => {
  const value = record(raw)
  return {
    ...value,
    id: id_of(value.id),
    name: text_of(value.name),
    description: text_of(value.description),
    class: text_of(value.class) || 'Audio/Device',
    formFactor: text_of(value.formFactor ?? value.form_factor) || 'speaker',
    profile: number_of(value.profile),
    profiles: list_of(value.profiles).map(adapt_profile),
    ports: list_of(value.ports).map(adapt_port),
  }
}
const adapt_node = (raw) => {
  const value = record(raw)
  return {
    ...value,
    id: id_of(value.id),
    name: text_of(value.name),
    description: text_of(value.description),
    class: text_of(value.class),
    app: text_of(value.app),
    media: text_of(value.media),
    volume: Math.max(0, number_of(value.volume)),
    mute: value.mute === true,
    channels: Math.max(1, Math.trunc(number_of(value.channels)) || 1),
    state: Math.trunc(number_of(value.state)),
    device: id_of(value.device),
  }
}
export const adapt_snapshot = (raw, levels) => {
  const value = record(raw)
  return {
    sink: text_of(value.sink ?? value.default_sink ?? value.defaultSink),
    source: text_of(value.source ?? value.default_source ?? value.defaultSource),
    levels: normalize_levels(levels !== undefined ? levels : value.levels),
    devices: list_of(value.devices).map(adapt_device),
    nodes: list_of(value.nodes).map(adapt_node),
  }
}
export const snapshot_of_response = (response, levels) => {
  const value = record(response)
  const raw = value.state ?? value.snapshot ?? (value.nodes !== undefined || value.sink !== undefined ? value : null)
  if (raw === null || raw === undefined || typeof raw !== 'object') return null
  return adapt_snapshot(raw, value.levels !== undefined ? value.levels : levels)
}
const endpoint_target = (node, kind, base, name) => {
  if (name !== '') return { kind, name }
  const id = id_of(node.id)
  return { kind, index: id >= base ? id - base : id }
}
export const node_target = (node) => {
  const value = record(node)
  const klass = text_of(value.class)
  const name = text_of(value.name)
  if (klass === 'Audio/Sink' || klass === 'sink') return endpoint_target(value, 'sink', SINK_NODE_BASE, name)
  if (klass === 'Audio/Source' || klass === 'source') return endpoint_target(value, 'source', SOURCE_NODE_BASE, name)
  if (klass === STREAM_INPUT_CLASS || klass.startsWith(STREAM_PREFIX)) {
    const base = klass === STREAM_INPUT_CLASS ? RECORD_NODE_BASE : PLAYBACK_NODE_BASE
    const id = id_of(value.id)
    if (id >= base) return { kind: 'stream', index: id - base }
    return name === '' ? null : { kind: 'stream', name }
  }
  return null
}
export const port_direction = (device, port_index) => {
  const target = Number(port_index)
  const port = list_of(record(device).ports).find((entry) => id_of(record(entry).index) === target)
  return port === undefined ? null : direction_code(record(port).direction)
}
