// model — the two record kinds the launcher searches and runs. An object is
// the direct thing you pick; an action is a verb that accepts it, optionally
// with an indirect object (its argument). Pure: no clock, no I/O, no display.

export const TYPES = Object.freeze(['application', 'command', 'file', 'folder', 'host', 'media', 'collection'])
export const ANY = '*'

export const DEFAULT_ACTIONS = Object.freeze({
  application: 'open',
  command: 'run',
  file: 'open',
  folder: 'open',
  host: 'ssh',
  media: 'play',
  collection: 'collection-run',
})

const text_of = (value) => String(value ?? '').trim()

const list_of = (value) => {
  const items = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]
  const seen = new Set()
  const kept = []
  for (const item of items) {
    const text = text_of(item)
    const key = text.toLowerCase()
    if (text === '' || seen.has(key)) continue
    seen.add(key)
    kept.push(text)
  }
  return Object.freeze(kept)
}

const type_of = (value) => (TYPES.includes(value) ? value : 'file')

const indirect_of = (value) => {
  if (value === null || value === undefined || value === '') return null
  if (value === ANY) return ANY
  if (Array.isArray(value)) {
    const types = [...new Set(value.map(type_of))]
    return types.length === 0 ? null : Object.freeze(types)
  }
  return type_of(value)
}

const field_of = (raw = {}) => {
  const name = text_of(raw?.name)
  if (name === '') return null
  return Object.freeze({
    name,
    label: text_of(raw?.label) || name,
    secret: raw?.secret === true,
    value: raw?.value ?? null,
    default: raw?.value ?? null,
  })
}

const fields_of = (value) =>
  Object.freeze((Array.isArray(value) ? value : []).map(field_of).filter((field) => field !== null))

export const create_object = (raw = {}) => {
  const source = raw ?? {}
  const id = text_of(source.id)
  if (id === '') return null
  return Object.freeze({
    id,
    type: type_of(source.type),
    label: text_of(source.label) || id,
    detail: text_of(source.detail),
    icon: text_of(source.icon),
    keywords: list_of(source.keywords),
    source: text_of(source.source),
    payload: source.payload ?? null,
  })
}

export const create_action = (raw = {}) => {
  const source = raw ?? {}
  const id = text_of(source.id)
  if (id === '') return null
  const types = list_of(source.types)
  return Object.freeze({
    id,
    label: text_of(source.label) || id,
    types: types.length === 0 ? Object.freeze([ANY]) : types,
    indirect: indirect_of(source.indirect),
    fields: fields_of(source.fields),
    object: text_of(source.object) || null,
    exec: text_of(source.exec) || null,
    when: typeof source.when === 'function' ? source.when : null,
    run: typeof source.run === 'function' ? source.run : null,
  })
}

export const applies = (action, type) => action.types.includes(ANY) || action.types.includes(type)

export const find_action = (actions, id) => actions.find((action) => action.id === id) ?? null

export const default_action = (type) => DEFAULT_ACTIONS[type] ?? 'open'

export const valid_objects = (entries) =>
  Object.freeze((Array.isArray(entries) ? entries : []).map(create_object).filter((entry) => entry !== null))

export const valid_actions = (entries) =>
  Object.freeze((Array.isArray(entries) ? entries : []).map(create_action).filter((entry) => entry !== null))
