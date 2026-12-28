// ewmh — EWMH/ICCCM window-manager requests and xdg state detection.

import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { deliver_masked } from 'rt:x11/server/events.js'
import { client_message_event } from 'rt:x11/server/protocol/events.js'
import { get_property } from 'rt:x11/server/properties.js'
import { root_window } from 'rt:x11/server/windows.js'

export const XDG_STATE = Object.freeze({
  MAXIMIZED: 1,
  FULLSCREEN: 2,
  RESIZING: 3,
  ACTIVATED: 4,
  TILED_LEFT: 5,
  TILED_RIGHT: 6,
  TILED_TOP: 7,
  TILED_BOTTOM: 8,
  SUSPENDED: 9,
})

const ICONIC_STATE = 3
const SOURCE_APPLICATION = 1
const MOVERESIZE_MOVE = 8
const MOVERESIZE_DIRECTION = Object.freeze({
  1: 1,
  2: 5,
  4: 7,
  8: 3,
  5: 0,
  6: 6,
  9: 2,
  10: 4,
})
const ROOT_MASK = EVENT_MASK.SubstructureRedirect | EVENT_MASK.SubstructureNotify

const property_atoms = (state, property) => {
  if (property === null || property === undefined || property.format !== 32) return []
  const view = new DataView(property.data.buffer, property.data.byteOffset, property.data.byteLength)
  const values = []
  for (let offset = 0; offset + 4 <= property.data.byteLength; offset += 4) values.push(view.getUint32(offset, true))
  return values
}

const prop_has = (state, window, name) => {
  const atom = state.atoms?.intern?.(name) ?? 0
  if (!(atom > 0)) return false
  const property = get_property(window, state.atoms.intern('_NET_WM_STATE'))
  return property_atoms(state, property).includes(atom)
}

const tiled_flags = (window) => {
  const value = window?.tiled ?? window?.tiling ?? null
  if (value === null || value === undefined) return {}
  if (typeof value === 'string') return { [value]: true }
  if (Array.isArray(value)) return Object.fromEntries(value.map((edge) => [edge, true]))
  return value
}

const focused = (state, window) => {
  if (window?.focused === true) return true
  const focus = state.input?.keyboard?.focus
  if (focus === window.id) return true
  const current = state.resources?.get?.(focus)
  return current !== null && current !== undefined && current.parent === window.id
}

export const toplevel_state_mask = (state, window) => {
  const mask = (value) => 1 << value
  let bits = 0
  const maximized = window?.maximized === true || prop_has(state, window, '_NET_WM_STATE_MAXIMIZED_HORZ')
  const fullscreen = window?.fullscreen === true || prop_has(state, window, '_NET_WM_STATE_FULLSCREEN')
  const activated = focused(state, window)
  const suspended = window?.suspended === true || window?.occluded === true
  const tiled = tiled_flags(window)
  if (maximized) bits |= mask(XDG_STATE.MAXIMIZED)
  if (fullscreen) bits |= mask(XDG_STATE.FULLSCREEN)
  if (activated) bits |= mask(XDG_STATE.ACTIVATED)
  if (tiled.left === true) bits |= mask(XDG_STATE.TILED_LEFT)
  if (tiled.right === true) bits |= mask(XDG_STATE.TILED_RIGHT)
  if (tiled.top === true) bits |= mask(XDG_STATE.TILED_TOP)
  if (tiled.bottom === true) bits |= mask(XDG_STATE.TILED_BOTTOM)
  if (suspended) bits |= mask(XDG_STATE.SUSPENDED)
  return { bits, maximized, fullscreen, activated, suspended, tiled }
}

const send_message = (state, window, atom_name, data) => {
  const root = root_window(state)
  if (root === null || root === undefined || window === null || window === undefined) return 0
  if (!state.atoms?.intern) return 0
  const type = state.atoms.intern(atom_name)
  return deliver_masked(state, root, ROOT_MASK, (client, sequence) =>
    client_message_event(sequence, { window: window.id, type, format: 32, data }, client.little))
}

const state_message = (state, window, action, first, second) =>
  send_message(state, window, '_NET_WM_STATE', [action, first, second, SOURCE_APPLICATION, 0])

export const request_maximize = (state, window, maximize) => {
  const horz = state.atoms.intern('_NET_WM_STATE_MAXIMIZED_HORZ')
  const vert = state.atoms.intern('_NET_WM_STATE_MAXIMIZED_VERT')
  return state_message(state, window, maximize ? 1 : 0, horz, vert)
}

export const request_fullscreen = (state, window, fullscreen) =>
  state_message(state, window, fullscreen ? 1 : 0, state.atoms.intern('_NET_WM_STATE_FULLSCREEN'), 0)

export const request_minimize = (state, window) =>
  send_message(state, window, 'WM_CHANGE_STATE', [ICONIC_STATE, 0, 0, 0, 0])

export const request_activate = (state, window) =>
  send_message(state, window, '_NET_ACTIVE_WINDOW', [SOURCE_APPLICATION, state.time ?? 0, 0, 0, 0])

const pointer_position = (state) => ({
  x: Math.round(state.input?.pointer?.x ?? 0),
  y: Math.round(state.input?.pointer?.y ?? 0),
})

export const request_move = (state, window) => {
  const point = pointer_position(state)
  return send_message(state, window, '_NET_WM_MOVERESIZE', [point.x, point.y, MOVERESIZE_MOVE, 1, SOURCE_APPLICATION])
}

export const request_resize = (state, window, edges) => {
  const direction = MOVERESIZE_DIRECTION[edges]
  if (direction === undefined) return 0
  const point = pointer_position(state)
  return send_message(state, window, '_NET_WM_MOVERESIZE', [point.x, point.y, direction, 1, SOURCE_APPLICATION])
}

export const apply_window_action = (state, window, action, arg = 0) => {
  if (window === null || window === undefined) return 0
  if (action === 1) return request_maximize(state, window, true)
  if (action === 2) return request_maximize(state, window, false)
  if (action === 3) return request_fullscreen(state, window, true)
  if (action === 4) return request_fullscreen(state, window, false)
  if (action === 5) return request_minimize(state, window)
  if (action === 6) return request_move(state, window)
  if (action === 7) return request_resize(state, window, arg)
  return 0
}
