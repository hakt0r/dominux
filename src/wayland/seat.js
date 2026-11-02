// seat — translate dominux X input into wl_seat events.
//
// Surfaces come from `src/wayland/surface.js`: its mapper exposes a Map of
// entries whose `window` is an X window record. Records that already carry an
// `x`/`y`/`width`/`height` rectangle (the pure-test shape) are used as-is.

import { absolute_position } from 'rt:x11/server/windows.js'

export const SEAT_ID = 1
export const X_TO_EVDEV = 8
const SCROLL_STEP = 120

const BUTTONS = new Map([[1, 272], [2, 274], [3, 273], [8, 275], [9, 276]])
const WHEELS = new Map([[4, [0, -SCROLL_STEP]], [5, [0, SCROLL_STEP]], [6, [1, -SCROLL_STEP]], [7, [1, SCROLL_STEP]]])

const noop = () => {}

const surfaces_of = (state) => state.waylandSurfaces ?? state.wayland?.surfaces ?? null

const window_id_of = (window) => (typeof window === 'number' ? window : window?.id ?? null)

const window_of = (state, surface) => {
  if (surface.window !== null && typeof surface.window === 'object') return surface.window
  return state.resources?.get(surface.window) ?? null
}

const geometry_of = (state, surface) => {
  if (typeof surface.x === 'number' && typeof surface.width === 'number') return surface
  const window = window_of(state, surface)
  if (window === null || window === undefined) return null
  const origin = absolute_position(state, window)
  return {
    id: surface.id,
    window: window.id,
    x: origin.x,
    y: origin.y,
    width: window.width,
    height: window.height,
    mapped: window.mapped,
    z: surface.z,
  }
}

export const surface_for_window = (state, window) => {
  const id = window_id_of(window)
  if (id === null) return null
  const surfaces = surfaces_of(state)
  if (surfaces === null) return null
  for (const surface of surfaces.values()) {
    if (window_id_of(surface.window) === id) return geometry_of(state, surface) ?? surface
  }
  return null
}

const has_geometry = (state) => {
  const surfaces = surfaces_of(state)
  if (surfaces === null) return false
  for (const surface of surfaces.values()) if (geometry_of(state, surface) !== null) return true
  return false
}

export const surface_at = (state, x, y) => {
  const surfaces = surfaces_of(state)
  if (surfaces === null) return null
  let found = null
  for (const surface of surfaces.values()) {
    const geometry = geometry_of(state, surface)
    if (geometry === null || geometry.mapped === false) continue
    if (x < geometry.x || y < geometry.y) continue
    if (x >= geometry.x + geometry.width || y >= geometry.y + geometry.height) continue
    if (found === null || (geometry.z ?? 0) >= (found.z ?? 0)) found = geometry
  }
  return found
}

// The host takes uint32_t time; the FFI marshaller only accepts signed i32, so
// the two's-complement bit pattern is what crosses the wire.
const timestamp = (host) => (host.now?.() ?? Date.now()) | 0

const deliver = (host, name, ...args) => {
  const result = host.call(name, ...args)
  if (result !== null && typeof result?.catch === 'function') result.catch(noop)
  return result
}

export const create_seat = (host) => {
  let keyboard_focus = null
  let pointer_focus = null

  const send = (name, ...args) => deliver(host, name, ...args)

  const focus = (surfaceId) => {
    const id = surfaceId ?? null
    if (id === keyboard_focus) return
    if (keyboard_focus !== null) send('keyboard_leave', SEAT_ID, keyboard_focus)
    keyboard_focus = id
    if (id !== null) send('keyboard_enter', SEAT_ID, id)
  }

  const focus_window = (state, window) => {
    const surface = surface_for_window(state, window)
    focus(surface === null ? null : surface.id)
  }

  const key = (keycode, pressed) => {
    const evdev = keycode - X_TO_EVDEV
    if (evdev < 0) return
    send('keyboard_key', SEAT_ID, timestamp(host), evdev, pressed ? 1 : 0)
  }

  const modifiers = (depressed, latched, locked, group) =>
    send('keyboard_modifiers', SEAT_ID, depressed >>> 0, latched >>> 0, locked >>> 0, group >>> 0)

  const pointer_enter = (surfaceId, x, y) => {
    pointer_focus = surfaceId
    send('pointer_enter', SEAT_ID, surfaceId, Math.round(x), Math.round(y))
  }

  const pointer_leave = (surfaceId) => {
    if (pointer_focus === surfaceId) pointer_focus = null
    send('pointer_leave', SEAT_ID, surfaceId)
  }

  const motion = (x, y) => send('pointer_motion', SEAT_ID, timestamp(host), Math.round(x), Math.round(y))

  const axis = (value, number = 0) => send('pointer_axis', SEAT_ID, timestamp(host), number, Math.round(value))

  const button = (number, pressed) => {
    const wheel = WHEELS.get(number)
    if (wheel !== undefined) {
      if (pressed) axis(wheel[1], wheel[0])
      return
    }
    const code = BUTTONS.get(number) ?? 271 + number
    send('pointer_button', SEAT_ID, timestamp(host), code, pressed ? 1 : 0)
  }

  const pointer_at = (state, x, y) => {
    const target = surface_at(state, x, y)
    if (target === null) {
      if (pointer_focus !== null) pointer_leave(pointer_focus)
      if (!has_geometry(state)) motion(x, y)
      return
    }
    const local_x = x - target.x
    const local_y = y - target.y
    if (target.id !== pointer_focus) {
      if (pointer_focus !== null) pointer_leave(pointer_focus)
      pointer_enter(target.id, local_x, local_y)
    }
    motion(local_x, local_y)
  }

  return {
    focus,
    unfocus: () => focus(null),
    focus_window,
    keyboard_surface: () => keyboard_focus,
    key,
    modifiers,
    pointer_enter,
    pointer_leave,
    pointer_surface: () => pointer_focus,
    pointer_at,
    motion,
    button,
    axis,
  }
}
