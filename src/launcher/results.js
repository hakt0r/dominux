import { ANY, applies, create_object, default_action, find_action } from './model.js'
import { rank_actions, rank_objects } from './match.js'
const EMPTY = Object.freeze([]), UNITS = Object.freeze(['B', 'K', 'M', 'G', 'T'])
const is_up = (object) => object?.payload?.up === true
const size_label = (bytes) => {
  let value = bytes, unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)}${UNITS[unit]}`
}
const detail_of = (item) => {
  const detail = String(item.detail ?? ''), mime = String(item.payload?.mime ?? ''), bytes = Number(item.payload?.size)
  const extra = [mime === '' || mime === 'inode/directory' ? '' : mime, bytes > 0 ? size_label(bytes) : ''].filter(
    Boolean,
  )
  return extra.length === 0 ? detail : `${detail}${detail === '' ? '' : ' · '}${extra.join(' · ')}`
}
const default_first = (ranked, type) => {
  const action = find_action(ranked, default_action(type))
  return action === null ? ranked : [action, ...ranked.filter((entry) => entry !== action)]
}
export const objects_for = (query, objects, options = {}) => {
  const up = objects.filter(is_up)
  return up.length === 0
    ? rank_objects(query, objects, options)
    : [...up, ...rank_objects(query, objects.filter((object) => !is_up(object)), options)]
}
export const actions_for = (object, query, actions, options = {}) => {
  if (object === null) return EMPTY
  const applicable = actions.filter((action) =>
    (action.object === null || action.object === object.id) && applies(action, object.type) &&
    (action.when === null || action.when === undefined || action.when(object))
  )
  const ranked = rank_actions(query, applicable, options)
  return String(query ?? '').trim() === '' ? default_first(ranked, object.type) : ranked
}
const declared = (indirect) => {
  if (indirect === null || indirect === undefined || indirect === '') return EMPTY
  if (indirect === ANY) return null
  return Array.isArray(indirect) ? indirect : [indirect]
}
const accepts_text = (action) => {
  const indirect = action?.indirect ?? null
  if (indirect === ANY) return true
  if (Array.isArray(indirect)) return indirect.includes('text') || indirect.includes(ANY)
  return indirect === 'text'
}
const text_argument = (query) =>
  create_object({
    id: `text:${query}`,
    type: 'text',
    label: query,
    detail: 'text argument',
    keywords: ['text'],
    source: 'text',
    payload: Object.freeze({ text: query }),
  })
export const indirects_for = (action, query, objects, options = {}) => {
  const types = declared(action?.indirect ?? null)
  if (types === EMPTY) return EMPTY
  const ranked = rank_objects(
    query,
    objects.filter((object) => !is_up(object) && (types === null || types.includes(object.type))),
    options,
  )
  const text = String(query ?? '')
  if (text.trim() === '' || !accepts_text(action)) return ranked
  const argument = text_argument(text)
  return argument === null ? ranked : [...ranked, argument]
}
export const row_of = (item, hint = '') =>
  Object.freeze({
    label: item.label,
    detail: detail_of(item),
    icon: item.icon ?? '',
    kind: item.type ?? item.id ?? '',
    hint,
  })
export const row_models = (items, hints = null) =>
  Object.freeze(items.map((item, at) => row_of(item, hints === null ? '' : hints[at] ?? '')))
