// state — the snapshot the native client publishes, normalised for the bar.
// The C side speaks ids, linear volume and SPA enums; this module owns names.

import { percent_of } from './scale.js'

const SINK_CLASS = 'Audio/Sink'
const SOURCE_CLASS = 'Audio/Source'
const STREAM_PREFIX = 'Stream/'
const ROLE_NAME = /HiFi__([A-Za-z0-9]+)__(?:sink|source)/
const AVAILABILITY = ['unknown', 'no', 'yes']
const DIRECTIONS = ['input', 'output']
const STATES = ['error', 'creating', 'suspended', 'idle', 'running']
const SUSPENDED = 1
const HIGH_PERCENT = 100
const FULL_UNIT = 1
const SINK_GLYPH = '󰕾'
const MUTED_GLYPH = '󰖁'

const text_of = (value) => String(value ?? '').trim()
const number_of = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const id_of = (value) => Math.max(0, Math.trunc(number_of(value)))
const record = (value) => (value !== null && typeof value === 'object' ? value : {})
const list_of = (value) => (Array.isArray(value) ? value : [])
const picked = (values, index, fallback) => values[index] ?? fallback
const clamp_unit = (value) => Math.max(0, Math.min(FULL_UNIT, number_of(value)))

const channel_pair = (value) => {
  if (!Array.isArray(value) || value.length === 0) return null
  const left = clamp_unit(value[0])
  return Object.freeze([left, value.length > 1 ? clamp_unit(value[1]) : left])
}

export const normalize_levels = (raw) => {
  const value = record(raw)
  const sink = channel_pair(value.sink)
  const source = channel_pair(value.source)
  return sink === null && source === null ? null : Object.freeze({ sink, source })
}

export const state_name = (value) => picked(STATES, number_of(value) + 1, 'error')
export const direction_name = (value) => picked(DIRECTIONS, number_of(value), 'input')
export const availability_name = (value) => picked(AVAILABILITY, number_of(value), 'unknown')

const profile_of = (raw) => {
  const value = record(raw)
  return Object.freeze({
    index: number_of(value.index),
    name: text_of(value.name),
    description: text_of(value.description),
    available: availability_name(value.available),
  })
}

const port_of = (raw) => {
  const value = record(raw)
  return Object.freeze({
    index: number_of(value.index),
    direction: direction_name(value.direction),
    device: number_of(value.device),
    name: text_of(value.name),
    description: text_of(value.description),
    available: availability_name(value.available),
    active: value.active === true,
  })
}

const by_index = (left, right) => left.index - right.index

const device_of = (raw) => {
  const value = record(raw)
  return Object.freeze({
    id: id_of(value.id),
    name: text_of(value.name),
    description: text_of(value.description),
    class: text_of(value.class),
    form_factor: text_of(value.formFactor),
    profile: number_of(value.profile),
    profiles: Object.freeze(list_of(value.profiles).map(profile_of).sort(by_index)),
    ports: Object.freeze(list_of(value.ports).map(port_of).sort(by_index)),
  })
}

const node_kind = (klass) => {
  if (klass === SINK_CLASS) return 'sink'
  if (klass === SOURCE_CLASS) return 'source'
  if (klass === `${STREAM_PREFIX}Output/Audio`) return 'stream-sink'
  if (klass === `${STREAM_PREFIX}Input/Audio`) return 'stream-source'
  return 'other'
}

const node_of = (raw) => {
  const value = record(raw)
  const klass = text_of(value.class)
  const state = number_of(value.state)
  const stream = klass.startsWith(STREAM_PREFIX)
  const volume = Math.max(0, number_of(value.volume))
  return Object.freeze({
    id: id_of(value.id),
    name: text_of(value.name),
    description: text_of(value.description),
    // A card exposes one sink per route (Speaker, HDMI3, Headphones…); the
    // long description is identical for all of them, so the route is the label.
    label: text_of(ROLE_NAME.exec(text_of(value.name))?.[1] ?? ''),
    class: klass,
    app: text_of(value.app),
    media: text_of(value.media),
    volume,
    percent: percent_of(volume),
    mute: value.mute === true,
    channels: Math.max(1, Math.trunc(number_of(value.channels)) || 1),
    state,
    state_name: state_name(state),
    device: id_of(value.device),
    kind: node_kind(klass),
    stream,
    // A paused client stream is suspended in the graph; idle is not corked.
    corked: stream && state === SUSPENDED,
  })
}

export const normalize_state = (raw = {}) => {
  const value = record(raw)
  return Object.freeze({
    sink: text_of(value.sink),
    source: text_of(value.source),
    levels: normalize_levels(value.levels),
    devices: Object.freeze(list_of(value.devices).map(device_of).sort((left, right) => left.id - right.id)),
    nodes: Object.freeze(list_of(value.nodes).map(node_of)),
  })
}

export const empty_state = () =>
  Object.freeze({ sink: '', source: '', levels: null, devices: Object.freeze([]), nodes: Object.freeze([]) })

const node_named = (state, klass, name) =>
  state.nodes.find((node) => node.kind === klass && node.name === name) ?? null

export const default_sink = (state) => node_named(state, 'sink', state.sink)
export const default_source = (state) => node_named(state, 'source', state.source)

export const device_for = (state, node) =>
  node === null || node === undefined ? null : state.devices.find((device) => device.id === node.device) ?? null

export const active_port = (device, direction) => {
  if (device === null || device === undefined) return null
  return device.ports.find((port) => port.active && port.direction === direction) ?? null
}

const compare_text = (left, right) => (left < right ? -1 : left > right ? 1 : 0)
export const stream_label = (node) => node.app || node.description || node.name

const compare_streams = (left, right) =>
  compare_text(stream_label(left), stream_label(right)) ||
  compare_text(left.media, right.media) ||
  left.id - right.id

export const sort_streams = (nodes) =>
  [...nodes.filter((node) => node.stream === true)].sort(compare_streams)

const sink_title = (sink) => {
  const name = sink.label || sink.description || sink.name
  const muted = sink.mute ? ' · muted' : ''
  return `${name} · ${sink.percent}%${muted}`
}

export const audio_element = (state, failure = '', levels = undefined, offline = false) => {
  const sink = default_sink(state)
  const graphic = levels === undefined ? state.levels ?? null : normalize_levels(levels)
  const level = sink === null || offline ? null : sink.percent / HIGH_PERCENT
  if (sink === null || offline) {
    return { text: `${MUTED_GLYPH} --`, tone: 'dim', title: failure || 'No audio device', level, levels: graphic }
  }
  const glyph = sink.mute ? MUTED_GLYPH : SINK_GLYPH
  const tone = sink.mute ? 'dim' : sink.percent > HIGH_PERCENT ? 'warn' : 'text'
  return { text: `${glyph} ${sink.percent}`, tone, title: sink_title(sink), level, levels: graphic }
}
