// resources — the X resource ID space and its type-checked lookup.

const TYPE_CHECKS = {
  window: (record) => record.type === 'window',
  pixmap: (record) => record.type === 'pixmap',
  drawable: (record) => record.type === 'window' || record.type === 'pixmap',
  gc: (record) => record.type === 'gc',
  colormap: (record) => record.type === 'colormap',
  cursor: (record) => record.type === 'cursor',
  font: (record) => record.type === 'font',
  picture: (record) => record.type === 'picture',
  glyphset: (record) => record.type === 'glyphset',
  region: (record) => record.type === 'region',
  damage: (record) => record.type === 'damage',
  fence: (record) => record.type === 'fence',
  counter: (record) => record.type === 'counter',
  alarm: (record) => record.type === 'alarm',
  segment: (record) => record.type === 'segment',
}

export const client_owns = (client, id) => id !== 0 && (id & ~client.mask) === client.base

export const get_resource = (state, id) => state.resources.get(id) ?? null

export const get_typed = (state, id, type) => {
  const record = state.resources.get(id)
  if (record === undefined || record === null) return null
  const check = TYPE_CHECKS[type]
  return check === undefined || check(record) ? record : null
}

export const next_id = (client) => {
  const id = client.base | (client.next << client.shift)
  client.next += 1
  return id
}

export const add_resource = (state, client, id, record, { steal = false } = {}) => {
  if (id === 0) return false
  if (!steal && state.resources.has(id)) return false
  record.id = id
  record.owner = client.id
  state.resources.set(id, record)
  return true
}

/**
 * Free one resource. Window destruction is recursive in `windows.js`; everything
 * else is a map delete plus an optional backend release hook.
 */
export const free_resource = (state, id, on_free = null) => {
  const record = state.resources.get(id)
  if (record === undefined) return false
  state.resources.delete(id)
  if (on_free !== null) on_free(record)
  else if (typeof record.release === 'function') record.release()
  return true
}

/** Free every resource owned by a client, for connection teardown. */
export const free_client_resources = (state, client, destroy_window) => {
  const owned = [...state.resources.values()].filter((record) => record.owner === client.id)
  for (const record of owned) {
    if (record.type === 'window') destroy_window(state, record.id, true)
    else free_resource(state, record.id)
  }
}
