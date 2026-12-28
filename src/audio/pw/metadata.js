// metadata — in-memory PipeWire metadata property store with change events.

const the_error = (error) => error
const key_of = (subject, key) => `${subject}:${key}`

export const create_metadata_store = (options = {}) => {
  const entries = new Map()
  const emit = (event) => {
    if (typeof options.on_change !== 'function') return
    Promise.resolve().then(() => options.on_change(event)).catch(the_error)
  }

  const find = (subject, key) => entries.get(key_of(subject, key)) ?? null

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

  const clear_subject = (subject) => {
    const removed = [...entries.values()].filter((entry) => entry.subject === subject)
    if (removed.length === 0) return false
    for (const entry of removed) entries.delete(key_of(entry.subject, entry.key))
    emit({ subject, key: null, type: null, value: null })
    return true
  }

  const clear = () => {
    const subjects = [...new Set([...entries.values()].map((entry) => entry.subject))]
    entries.clear()
    for (const subject of subjects) emit({ subject, key: null, type: null, value: null })
    return subjects.length > 0
  }

  const set_json = (subject, key, value) => set(subject, key, 'Spa:String:JSON', JSON.stringify(value))
  const get = (subject, key) => find(subject, key)?.value ?? null
  const list = () => [...entries.values()].map((entry) => ({ ...entry }))
  const clone = () => create_metadata_store(options)

  return { set, clear, clear_subject, set_json, get, list, clone }
}

export const parse_default_name = (text) => {
  if (typeof text !== 'string' || text === '') return null
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return null
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const name = parsed.name
  return typeof name === 'string' && name !== '' ? name : null
}
