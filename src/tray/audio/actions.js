// actions — the menu speaks one flat action string; this is the only parser.
// Every action is `audio:<verb>[:<arg>…]`, and a malformed one is a value.

import { clamp_percent } from './scale.js'

const PREFIX = 'audio:'
const SOURCE = 'source'
const SINK = 'sink'
const DELTA_LIMIT = 150

const number_of = (value) => {
  const text = String(value ?? '').trim()
  if (text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

const integer = (value) => {
  const parsed = number_of(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

const id_of = (value) => {
  const parsed = integer(value)
  return parsed === null || parsed < 0 ? null : parsed
}

const percent_of = (value) => {
  const parsed = number_of(value)
  return parsed === null ? null : clamp_percent(parsed)
}

const delta_of = (value) => {
  const parsed = integer(value)
  if (parsed === null) return null
  return Math.max(-DELTA_LIMIT, Math.min(DELTA_LIMIT, parsed))
}

const default_action = (kind, first) => {
  if (first === undefined) return { kind, target: SINK }
  if (first === SOURCE) return { kind, target: SOURCE }
  return null
}

const volume_action = (kind, first) => {
  const delta = delta_of(first)
  return delta === null ? null : { kind, target: SINK, delta }
}

const set_action = (kind, first) => {
  const percent = percent_of(first)
  return percent === null ? null : { kind, target: SINK, percent }
}

const node_action = (kind, first, second) => {
  const id = id_of(first)
  if (id === null) return null
  if (kind === 'stream-mute') return { kind, id }
  const value = kind === 'stream-volume' ? delta_of(second) : percent_of(second)
  if (value === null) return null
  return kind === 'stream-volume' ? { kind, id, delta: value } : { kind, id, percent: value }
}

const device_action = (kind, first, second) => {
  const device = id_of(first)
  const value = integer(second)
  if (device === null || value === null || value < 0) return null
  return kind === 'profile' ? { kind, device, profile: value } : { kind, device, index: value }
}

const parse_parts = (kind, first, second) => {
  switch (kind) {
    case 'sink':
    case 'source': {
      const id = id_of(first)
      return id === null ? null : { kind, id }
    }
    case 'mute':
      return default_action(kind, first)
    case 'volume':
      return volume_action(kind, first)
    case 'volume-set':
      return set_action(kind, first)
    case 'source-volume': {
      const delta = delta_of(first)
      return delta === null ? null : { kind: 'volume', target: SOURCE, delta }
    }
    case 'source-volume-set': {
      const percent = percent_of(first)
      return percent === null ? null : { kind: 'volume-set', target: SOURCE, percent }
    }
    case 'stream-mute':
    case 'stream-volume':
    case 'stream-volume-set':
      return node_action(kind, first, second)
    case 'profile':
    case 'port':
      return device_action(kind, first, second)
    default:
      return null
  }
}

export const parse_action = (action) => {
  const value = String(action ?? '')
  if (!value.startsWith(PREFIX)) return null
  const [kind, first, second] = value.slice(PREFIX.length).split(':')
  return parse_parts(kind, first, second)
}
