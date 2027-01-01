export const TYPES = Object.freeze([
  'application',
  'command',
  'file',
  'folder',
  'host',
  'media',
  'collection',
  'action',
  'text',
])
export const ANY = '*'
const DEFAULT_ACTIONS = Object.freeze({
  application: 'open',
  command: 'run',
  file: 'open',
  folder: 'open',
  host: 'ssh',
  media: 'play',
  collection: 'collection-run',
  action: 'invoke',
  text: 'encode-url',
})
const text_of = (value) => String(value ?? '').trim()
const list_of = (value) => {
  const items = Array.isArray(value) ? value : value === null || value === undefined ? [] : [value],
    seen = new Set(),
    kept = []
  for (const item of items) {
    const text = text_of(item), key = text.toLowerCase()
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
  if (!Array.isArray(value)) return type_of(value)
  const types = [...new Set(value.map(type_of))]
  return types.length === 0 ? null : Object.freeze(types)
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
const command_of = (value) => {
  if (typeof value === 'string') {
    const parts = value.trim().split(/\s+/).filter((part) => part !== '')
    return parts.length === 0 ? null : Object.freeze(parts)
  }
  if (!Array.isArray(value)) return null
  const argv = value.map(String).filter((part) => part !== '')
  return argv.length === 0 ? null : Object.freeze(argv)
}
export const create_object = (raw = {}) => {
  const source = raw ?? {}, id = text_of(source.id)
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
  const source = raw ?? {}, id = text_of(source.id)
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
    command: command_of(source.command),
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
