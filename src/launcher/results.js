// results — the rows each pane offers for a query. Pure: it decides order and
// nothing else; the controller owns the sentence, the page owns the pixels.

import { applies, default_action, find_action } from './model.js'
import { rank_actions, rank_objects } from './match.js'

const EMPTY = Object.freeze([])

const default_first = (ranked, type) => {
  const action = find_action(ranked, default_action(type))
  return action === null ? ranked : [action, ...ranked.filter((entry) => entry !== action)]
}

export const objects_for = (query, objects, options = {}) => rank_objects(query, objects, options)

export const actions_for = (object, query, actions, options = {}) => {
  if (object === null) return EMPTY
  const applicable = actions.filter(
    (action) => (action.object === null || action.object === object.id) && applies(action, object.type),
  )
  const ranked = rank_actions(query, applicable, options)
  return String(query ?? '').trim() === '' ? default_first(ranked, object.type) : ranked
}

export const indirects_for = (action, query, objects, options = {}) => {
  if (action === null || action.indirect === null) return EMPTY
  const candidates = objects.filter((object) => object.type === action.indirect)
  return rank_objects(query, candidates, options)
}

export const row_of = (item) =>
  Object.freeze({
    label: item.label,
    detail: item.detail ?? '',
    icon: item.icon ?? '',
    kind: item.type ?? item.id ?? '',
  })

export const row_models = (items) => Object.freeze(items.map(row_of))
