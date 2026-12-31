import { text_of } from '../value.js'
import { percent_of } from './scale.js'
const SINK_CLASS = 'Audio/Sink'
const SOURCE_CLASS = 'Audio/Source'
const STREAM_PREFIX = 'Stream/'
const ROLE_NAME = /HiFi__([A-Za-z0-9]+)__(?:sink|source)/
const PRO_ROUTE = /\.pro-(?:output|input)-(\d+)$/
const KIND_ORDER = Object.freeze({ sink: 0, source: 1, 'stream-sink': 2, 'stream-source': 2, other: 3 })
const AVAILABILITY = ['unknown', 'no', 'yes']
const DIRECTIONS = ['input', 'output']
const STATES = ['error', 'creating', 'suspended', 'idle', 'running']
export const SINK_GLYPH = '󰕾'
export const MUTED_GLYPH = '󰖁'
export const SOURCE_GLYPH = '󰍬'
export const SOURCE_MUTED_GLYPH = '󰍭'
const number_of = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const id_of = (value) => Math.max(0, Math.trunc(number_of(value)))
const record = (value) => (value !== null && typeof value === 'object' ? value : {})
const list_of = (value) => (Array.isArray(value) ? value : [])
const compare_text = (left, right) => (left < right ? -1 : left > right ? 1 : 0)
const rank_of = (preferred) => (preferred ? 0 : 1)
const clamp_unit = (value) => Math.max(0, Math.min(1, number_of(value)))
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
const state_name = (value) => STATES[number_of(value) + 1] ?? 'error'
const direction_name = (value) => DIRECTIONS[number_of(value)] ?? 'input'
const availability_name = (value) => AVAILABILITY[number_of(value)] ?? 'unknown'
const by_index = (left, right) => left.index - right.index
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
const profile_identity = (profile) => profile.name || profile.description || `index:${profile.index}`
const port_identity = (port) => port.name || port.description || `index:${port.index}`
const profile_choice = (active) => (left, right) =>
  rank_of(left.index === active) - rank_of(right.index === active) || left.index - right.index
const port_choice = (left, right) =>
  rank_of(left.active) - rank_of(right.active) || left.index - right.index
const profile_order = (left, right) =>
  rank_of(left.name === 'off') - rank_of(right.name === 'off') || compare_text(left.name, right.name) ||
  compare_text(left.description, right.description) || left.index - right.index
const unique_by = (items, identity, compare) => {
  const kept = new Map()
  const unkeyed = []
  for (const item of items) {
    const key = identity(item)
    if (key === null) unkeyed.push(item)
    else if (!kept.has(key) || compare(item, kept.get(key)) < 0) kept.set(key, item)
  }
  return [...kept.values(), ...unkeyed]
}
const profiles_of = (raw, active) =>
  Object.freeze(unique_by(list_of(raw).map(profile_of), profile_identity, profile_choice(active)).sort(profile_order))
const ports_of = (raw) =>
  Object.freeze(unique_by(list_of(raw).map(port_of), port_identity, port_choice).sort(by_index))
const device_of = (raw) => {
  const value = record(raw)
  const profile = number_of(value.profile)
  return Object.freeze({
    id: id_of(value.id),
    name: text_of(value.name),
    description: text_of(value.description),
    class: text_of(value.class),
    form_factor: text_of(value.formFactor),
    profile,
    profiles: profiles_of(value.profiles, profile),
    ports: ports_of(value.ports),
  })
}
const device_identity = (device) => device.name || device.description || `id:${device.id}`
const device_order = (left, right) =>
  compare_text(left.name, right.name) || compare_text(left.description, right.description) || left.id - right.id
const devices_of = (raw) =>
  Object.freeze(unique_by(list_of(raw).map(device_of), device_identity, device_order).sort(device_order))
const node_kind = (klass) =>
  klass === SINK_CLASS
    ? 'sink'
    : klass === SOURCE_CLASS
    ? 'source'
    : klass === `${STREAM_PREFIX}Output/Audio`
    ? 'stream-sink'
    : klass === `${STREAM_PREFIX}Input/Audio`
    ? 'stream-source'
    : 'other'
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
    corked: stream && state === 1,
  })
}
const route_base = (node) => (node.name === '' ? node.description : node.name.replace(PRO_ROUTE, ''))
const route_index = (node) => {
  const match = PRO_ROUTE.exec(node.name)
  return match === null ? -1 : Number(match[1])
}
const node_identity = (node) => {
  if (node.kind !== 'sink' && node.kind !== 'source') return null
  const base = route_base(node)
  return base === '' ? null : `${node.kind}:${base}`
}
const default_rank = (node, defaults) => rank_of(node.name === defaults[node.kind])
const node_choice = (defaults) => (left, right) =>
  default_rank(left, defaults) - default_rank(right, defaults) || route_index(left) - route_index(right) ||
  compare_text(left.name, right.name) || compare_text(left.description, right.description) || left.id - right.id
const node_order = (left, right) =>
  KIND_ORDER[left.kind] - KIND_ORDER[right.kind] || compare_text(left.description, right.description) ||
  compare_text(left.name, right.name) || left.id - right.id
const nodes_of = (raw, defaults) =>
  Object.freeze(unique_by(list_of(raw).map(node_of), node_identity, node_choice(defaults)).sort(node_order))
export const normalize_state = (raw = {}) => {
  const value = record(raw)
  const sink = text_of(value.sink)
  const source = text_of(value.source)
  return Object.freeze({
    sink,
    source,
    levels: normalize_levels(value.levels),
    devices: devices_of(value.devices),
    nodes: nodes_of(value.nodes, { sink, source }),
  })
}
export const empty_state = () =>
  Object.freeze({ sink: '', source: '', levels: null, devices: Object.freeze([]), nodes: Object.freeze([]) })
const node_patch = (state, id, fields) => ({
  ...state,
  nodes: state.nodes.map((node) => (node.id === id ? { ...node, ...fields } : node)),
})
const device_patch = (state, id, fields) => ({
  ...state,
  devices: state.devices.map((device) => (device.id === id ? { ...device, ...fields } : device)),
})
// Apply one optimistic patch to a normalized snapshot. Pending overlays are
// replayed on top of every fresh snapshot so a late poll cannot erase them.
export const patch_state = (state, patch) => {
  if (patch === null || patch === undefined) return state
  if (patch.type === 'volume') {
    return node_patch(state, patch.id, { volume: patch.volume, percent: patch.percent })
  }
  if (patch.type === 'mute') return node_patch(state, patch.id, { mute: patch.mute })
  if (patch.type === 'default') return { ...state, [patch.target]: patch.name }
  if (patch.type === 'profile') return device_patch(state, patch.device, { profile: patch.profile })
  if (patch.type === 'port') {
    return {
      ...state,
      devices: state.devices.map((device) => {
        if (device.id !== patch.device) return device
        const ports = device.ports.map((entry) => ({
          ...entry,
          active: entry.direction === patch.direction ? entry.index === patch.index : entry.active,
        }))
        return { ...device, ports }
      }),
    }
  }
  return state
}
export const pending_state = (state, entries) => {
  let next = state
  for (const entry of entries) next = patch_state(next, entry.patch)
  return next
}
const node_named = (state, klass, name) => state.nodes.find((node) => node.kind === klass && node.name === name) ?? null
export const default_sink = (state) => node_named(state, 'sink', state.sink)
export const default_source = (state) => node_named(state, 'source', state.source)
export const device_for = (state, node) =>
  node === null || node === undefined ? null : state.devices.find((device) => device.id === node.device) ?? null
export const active_port = (device, direction) => {
  if (device === null || device === undefined) return null
  return device.ports.find((port) => port.active && port.direction === direction) ?? null
}
export const stream_label = (node) => node.app || node.description || node.name
export const sort_streams = (nodes) =>
  nodes.filter((node) => node.stream === true).sort((left, right) =>
    compare_text(stream_label(left), stream_label(right)) || compare_text(left.media, right.media) || left.id - right.id
  )
export const audio_element = (state, failure = '', levels = undefined, offline = false) => {
  const sink = default_sink(state)
  const graphic = levels === undefined ? state.levels ?? null : normalize_levels(levels)
  const level = sink === null || offline ? null : sink.percent / 100
  if (sink === null || offline) {
    return { text: MUTED_GLYPH, tone: 'dim', title: failure || 'No audio device', level, levels: graphic }
  }
  const name = sink.label || sink.description || sink.name
  const muted = sink.mute ? ' · muted' : ''
  return {
    text: sink.mute ? MUTED_GLYPH : SINK_GLYPH,
    tone: sink.mute ? 'dim' : sink.percent > 100 ? 'warn' : 'text',
    title: `${name} · ${sink.percent}%${muted}`,
    level,
    levels: graphic,
  }
}
