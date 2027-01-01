import { actions_for_objects } from './actions.js'
export const merge_objects = (lists = []) => {
  const by_id = new Map()
  for (const list of lists) for (const object of list) if (!by_id.has(object.id)) by_id.set(object.id, object)
  return [...by_id.values()]
}
export const build_catalog = (objects = [], actions = []) =>
  Object.freeze({ objects: Object.freeze([...objects]), actions: actions_for_objects(objects, actions) })
