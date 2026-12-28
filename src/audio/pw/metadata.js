import { attempt } from '../../async.js'
import { parse_json } from '../errors.js'
const key_of = (subject, key) => `${subject}:${key}`
export const create_metadata_store = (options = {}) => {
  const entries = new Map()
  const emit = (event) => {
    if (typeof options.on_change === 'function') attempt(() => options.on_change(event))
  }
  const find = (subject, key) => entries.get(key_of(subject, key)) ?? null
  const clear_subject = (subject) => {
    const removed = [...entries.values()].filter((entry) => entry.subject === subject)
    if (removed.length === 0) return false
    for (const entry of removed) entries.delete(key_of(entry.subject, entry.key))
    emit({ subject, key: null, type: null, value: null })
    return true
  }
  const set = (subject, key, type, value) => {
    if (key === null || key === undefined) return clear_subject(subject)
    const existing = find(subject, key)
    if (value === null || value === undefined) {
      if (existing === null) return false
      entries.delete(key_of(subject, key))
      emit({ subject, key, type: null, value: null })
      return true
    }
    const next_type = type === null || type === undefined ? (existing?.type ?? null) : String(type)
    const next_value = String(value)
    if (existing !== null && existing.type === next_type && existing.value === next_value) return false
    entries.set(key_of(subject, key), { subject, key: String(key), type: next_type, value: next_value })
    emit({ subject, key: String(key), type: next_type, value: next_value })
    return true
  }
  const clear = () => {
    const subjects = [...new Set([...entries.values()].map((entry) => entry.subject))]
    entries.clear()
    for (const subject of subjects) emit({ subject, key: null, type: null, value: null })
    return subjects.length > 0
  }
  return {
    set,
    clear,
    clear_subject,
    set_json: (subject, key, value) => set(subject, key, 'Spa:String:JSON', JSON.stringify(value)),
    get: (subject, key) => find(subject, key)?.value ?? null,
    list: () => [...entries.values()].map((entry) => ({ ...entry })),
    clone: () => create_metadata_store(options),
  }
}
export const parse_default_name = (text) => {
  if (typeof text !== 'string' || text === '') return null
  const parsed = parse_json(text)
  if (parsed instanceof Error || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const name = parsed.name
  return typeof name === 'string' && name !== '' ? name : null
}
