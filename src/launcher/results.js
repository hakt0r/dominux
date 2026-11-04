// results — the rows each pane offers for a query. Pure: it decides order and
// nothing else; the controller owns the sentence, the page owns the pixels.

import { ANY, applies, default_action, find_action } from './model.js'
import { rank_actions, rank_objects } from './match.js'

const EMPTY = Object.freeze([])
const UNITS = Object.freeze(['B', 'K', 'M', 'G', 'T'])

const is_up = (object) => object?.payload?.up === true

const size_label = (bytes) => {
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${unit === 0 || value >= 10 ? Math.round(value) : value.toFixed(1)}${UNITS[unit]}`
}

const detail_of = (item) => {
  const detail = String(item.detail ?? '')
  const mime = String(item.payload?.mime ?? '')
  const bytes = Number(item.payload?.size)
  const mime_label = mime === '' || mime === 'inode/directory' ? '' : mime
  const extra = [mime_label, bytes > 0 ? size_label(bytes) : ''].filter(Boolean)
  if (extra.length === 0) return detail
  return `${detail}${detail === '' ? '' : ' · '}${extra.join(' · ')}`
}

const default_first = (ranked, type) => {
  const action = find_action(ranked, default_action(type))
  return action === null ? ranked : [action, ...ranked.filter((entry) => entry !== action)]
}

export const objects_for = (query, objects, options = {}) => {
  const up = objects.filter(is_up)
  if (up.length === 0) return rank_objects(query, objects, options)
  const rest = objects.filter((object) => !is_up(object))
  return [...up, ...rank_objects(query, rest, options)]
}

export const actions_for = (object, query, actions, options = {}) => {
  if (object === null) return EMPTY
  const applicable = actions.filter(
    (action) =>
      (action.object === null || action.object === object.id) &&
      applies(action, object.type) &&
      (action.when === null || action.when === undefined || action.when(object)),
  )
  const ranked = rank_actions(query, applicable, options)
  return String(query ?? '').trim() === '' ? default_first(ranked, object.type) : ranked
}

const declared = (indirect) => {
  if (indirect === null || indirect === undefined || indirect === '') return EMPTY
  if (indirect === ANY) return null
  return Array.isArray(indirect) ? indirect : [indirect]
}

export const indirects_for = (action, query, objects, options = {}) => {
  const types = declared(action?.indirect ?? null)
  if (types === EMPTY) return EMPTY
  const candidates = objects.filter((object) => !is_up(object) && (types === null || types.includes(object.type)))
  return rank_objects(query, candidates, options)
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
