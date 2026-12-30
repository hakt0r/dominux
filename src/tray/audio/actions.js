import { clamp_percent } from './scale.js'
const PREFIX = 'audio:'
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
const parse_parts = (kind, first, second) => {
  if (kind === 'sink' || kind === 'source') {
    const id = id_of(first)
    return id === null ? null : { kind, id }
  }
  if (kind === 'mute') {
    if (first === undefined) return { kind, target: 'sink' }
    return first === 'source' ? { kind, target: 'source' } : null
  }
  if (kind === 'volume-set' || kind === 'source-volume-set') {
    const percent = percent_of(first)
    return percent === null ? null : { kind: 'volume-set', target: kind === 'volume-set' ? 'sink' : 'source', percent }
  }
  if (kind === 'stream-mute' || kind === 'stream-volume-set') {
    const id = id_of(first)
    if (id === null) return null
    if (kind === 'stream-mute') return { kind, id }
    const percent = percent_of(second)
    return percent === null ? null : { kind, id, percent }
  }
  if (kind === 'profile' || kind === 'port') {
    const device = id_of(first)
    const value = integer(second)
    if (device === null || value === null || value < 0) return null
    return kind === 'profile' ? { kind, device, profile: value } : { kind, device, index: value }
  }
  return null
}
export const parse_action = (action) => {
  const value = String(action ?? '')
  if (!value.startsWith(PREFIX)) return null
  const [kind, first, second] = value.slice(PREFIX.length).split(':')
  return parse_parts(kind, first, second)
}
