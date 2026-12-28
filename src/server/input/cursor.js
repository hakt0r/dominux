// input/cursor — per-master pointer cursor selection and sync. The root
// state.cursor* properties remain live aliases of the core master cursor.

import { set_cursor } from '../../backend/cursor.js'
import { apply_cursor } from 'rt:x11/server/core/cursor.js'
import { active_pointer } from 'rt:x11/server/grabs.js'
import { trace } from '../trace.js'
import { pointer_window } from './hit.js'
import { bind_state_aliases, core_master, resolve_master } from './state.js'

const owned_cursor = (state, window) => {
  for (let current = window; current !== null && current !== undefined; current = state.resources.get(current.parent)) {
    if (current.attributes?.cursor !== undefined && current.attributes.cursor !== 0) return current.attributes.cursor
    if (current.parent === 0) break
  }
  return 0
}

const grab_cursor = (state, master = null) => {
  const grab = active_pointer(state, master)
  return grab === null ? 0 : grab.cursor
}

const pair_of = (state, master) => {
  if (master === null || master === undefined) return core_master(state)
  return resolve_master(state, master) ?? core_master(state)
}

export const sync_pointer_cursor = (state, window, master = null) => {
  bind_state_aliases(state)
  const pair = pair_of(state, master)
  if (pair === null) return
  const target = window === undefined || window === null ? pointer_window(state, pair) : window
  const id = grab_cursor(state, pair) || owned_cursor(state, target)
  const record = pair.cursor
  trace('cursor/sync', () => ({ id, previous: record?.resourceId, window: target?.id ?? 0 }))
  const previous = record?.resourceId ?? 0
  if (previous === id) return
  if (record !== null && record !== undefined) record.resourceId = id
  if (id === 0) set_cursor(state, 'default', pair)
  else apply_cursor(state, state.resources.get(id) ?? null, false, pair)
}

export const change_cursor = (state, master, window, cursor, deviceid = null) => {
  bind_state_aliases(state)
  const pair = pair_of(state, master)
  if (pair === null) return null
  pair.cursor.xi = { window, cursor, deviceid: deviceid ?? pair.pointerId }
  pair.cursor.resourceId = cursor
  if (cursor === 0) set_cursor(state, 'default', pair)
  else {
    const record = state.resources.get(cursor) ?? null
    if (record !== null) apply_cursor(state, record, true, pair)
  }
  return pair.cursor
}
