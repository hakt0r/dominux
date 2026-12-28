// seat — translate dominux X input into wl_seat events.
//
// Every send is gated on a focused Wayland surface: no keyboard focus means no
// key/modifier event, no pointer focus means no motion/button/axis event. The
// host broadcasts to every client when its focus pointer is NULL, so the gate
// must live here rather than in the caller.

import { absolute_position } from 'rt:x11/server/windows.js'
import { clamp_to_region } from './constraints.js'
import { repeat_info_of } from './keymap.js'
import { surface_scale_for } from './outputs.js'
import { to_fixed } from './relative_pointer.js'
import { pixels_to_logical, session_scale } from './scale.js'

export const SEAT_ID = 1
export const X_TO_EVDEV = 8
export const AXIS_SOURCE_WHEEL = 0
export const AXIS_SOURCE_FINGER = 1
export const AXIS_SOURCE_CONTINUOUS = 2
const FALLBACK_DISCRETE = 120
const SCROLL_STEP = 120
const MAX_AXIS_SOURCE = 3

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

const stack_rank = (state, surface, geometry) => {
  if (typeof surface.z === 'number') return surface.z
  const window = state.resources?.get(geometry.window)
  if (window === undefined || window === null) return 0
  const parent = state.resources?.get(window.parent)
  if (!Array.isArray(parent?.children)) return 0
  return parent.children.indexOf(window.id)
}

export const surface_at = (state, x, y) => {
  const surfaces = surfaces_of(state)
  if (surfaces === null) return null
  let found = null
  let found_rank = null
  for (const surface of surfaces.values()) {
    const geometry = geometry_of(state, surface)
    if (geometry === null || geometry.mapped === false) continue
    if (x < geometry.x || y < geometry.y) continue
    if (x >= geometry.x + geometry.width || y >= geometry.y + geometry.height) continue
    const rank = stack_rank(state, surface, geometry)
    if (found === null || rank >= found_rank) {
      found = geometry
      found_rank = rank
    }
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

const target_for = (state, x, y, over) => {
  if (over === undefined) return surface_at(state, x, y)
  if (over === null) return null
  const surface = surface_for_window(state, over)
  if (surface === null) return null
  return surface.mapped === false ? null : surface
}

const target_scale = (state, id) => {
  const surfaces = surfaces_of(state)
  const entry = surfaces instanceof Map ? surfaces.get(id) ?? null : null
  return entry?.outputs instanceof Set && entry.outputs.size > 0 ? surface_scale_for(state, entry) : session_scale(state)
}

export const forget_surface_focus = (state, id) => {
  const seat = state?.waylandSeat
  if (typeof seat?.forget_surface === 'function') seat.forget_surface(id)
  return null
}

const discrete_of = (value) => {
  const steps = Math.round(value / SCROLL_STEP)
  return steps !== 0 && Math.abs(value - steps * SCROLL_STEP) < 1e-6 ? steps : null
}

const value120_of = (value, options) => {
  const explicit = Number(options?.value120)
  if (Number.isFinite(explicit)) return Math.round(explicit)
  if (Number.isFinite(value)) return Math.round(value)
  return FALLBACK_DISCRETE
}

const source_of = (options) => {
  const source = Number(options?.source)
  return Number.isInteger(source) && source >= 0 && source <= MAX_AXIS_SOURCE ? source : AXIS_SOURCE_WHEEL
}

const escape_key = (keycode) => keycode === 9

const inside_popup = (surfaces, popupId, surfaceId) => {
  let current = surfaces.get(surfaceId) ?? null
  for (let depth = 0; current !== null && current !== undefined && depth < 64; depth++) {
    if (current.id === popupId) return true
    current = current.parent === null || current.parent === undefined ? null : surfaces.get(current.parent) ?? null
  }
  return false
}

export const create_seat = (host, options = {}) => {
  let keyboard_focus = null
  let pointer_focus = null
  let repeat = { delay: 0, interval: 0 }
  let lastState = null
  let lastPointer = null
  let lastBounds = null
  const constraints = options.constraints ?? null
  const gestures = options.gestures ?? null
  const touch = options.touch ?? null
  const dismiss_grabs = (state, keepSurfaceId) => {
    const surfaces = surfaces_of(state)
    if (!(surfaces instanceof Map)) return null
    for (const entry of surfaces.values()) {
      if (entry.kind !== 'popup' || entry.grab === null || entry.grab === undefined) continue
      if (keepSurfaceId !== null && keepSurfaceId !== undefined && inside_popup(surfaces, entry.id, keepSurfaceId)) continue
      entry.grab = null
      deliver(host, 'popup_done', entry.id)
    }
    return null
  }
  const supported = (name) => typeof host.has === 'function' && host.has(name)
  const has_frame = supported('pointer_frame')
  const has_axis_source = supported('pointer_axis_source')
  const has_value120 = supported('pointer_axis_value120')
  const has_discrete = supported('pointer_axis_discrete')
  const has_repeat_info = supported('keyboard_repeat_info')
  const has_relative = supported('relative_motion')
  const has_gestures = supported('gesture_swipe_begin')
  const has_touch = supported('touch_down') || touch !== null
  const constraint_of = (surface) => (constraints?.constraint_for?.(surface) ?? null)
  const relative = (dx, dy, unaccelX = dx, unaccelY = dy) => {
    if (pointer_focus === null || !has_relative) return null
    if (dx === 0 && dy === 0 && unaccelX === 0 && unaccelY === 0) return null
    send('relative_motion', SEAT_ID, timestamp(host), to_fixed(dx), to_fixed(dy),
      to_fixed(unaccelX), to_fixed(unaccelY))
    return null
  }

  const send = (name, ...args) => deliver(host, name, ...args)
  const send_key = (name, ...args) => (keyboard_focus === null ? null : send(name, ...args))
  const send_pointer = (name, ...args) => (pointer_focus === null ? null : send(name, ...args))

  const frame = () => (has_frame ? send('pointer_frame', SEAT_ID) : null)

  const emit_axis_source = (source) => {
    if (has_axis_source && pointer_focus !== null) send('pointer_axis_source', SEAT_ID, source)
  }

  const emit_axis_value = (number, value, options) => {
    const value120 = value120_of(value, options)
    const discrete = options?.discrete === undefined ? discrete_of(value) : Number(options.discrete)
    if (has_discrete && Number.isFinite(discrete) && discrete !== 0) {
      send('pointer_axis_discrete', SEAT_ID, number, Math.round(discrete))
    }
    if (has_value120) send('pointer_axis_value120', SEAT_ID, number, value120)
    send('pointer_axis', SEAT_ID, timestamp(host), number, Math.round(value))
  }

  const focus = (surfaceId) => {
    const id = surfaceId ?? null
    if (id === keyboard_focus) return
    if (keyboard_focus !== null) send('keyboard_leave', SEAT_ID, keyboard_focus)
    keyboard_focus = id
    if (id !== null) send('keyboard_enter', SEAT_ID, id)
  }

  const focus_window = (state, window) => {
    lastState = state
    const surface = surface_for_window(state, window)
    focus(surface === null ? null : surface.id)
  }

  const key = (keycode, pressed, synthetic = false) => {
    if (pressed && !synthetic && escape_key(keycode) && lastState !== null) dismiss_grabs(lastState, null)
    if (synthetic || keyboard_focus === null) return
    const evdev = keycode - X_TO_EVDEV
    if (evdev < 0) return
    send('keyboard_key', SEAT_ID, timestamp(host), evdev, pressed ? 1 : 0)
  }

  const modifiers = (depressed, latched, locked, group) =>
    send_key('keyboard_modifiers', SEAT_ID, depressed >>> 0, latched >>> 0, locked >>> 0, group >>> 0)

  const cursor_sync = () => {
    const state = options.state ?? lastState
    Promise.resolve().then(() => state?.waylandCursorBridge?.sync?.()).catch(noop)
  }

  const pointer_enter = (surfaceId, x, y) => {
    pointer_focus = surfaceId
    lastPointer = { x, y }
    send('pointer_enter', SEAT_ID, surfaceId, Math.round(x), Math.round(y))
    frame()
    cursor_sync()
  }

  const pointer_leave = (surfaceId) => {
    if (pointer_focus !== surfaceId) return
    pointer_focus = null
    lastPointer = null
    lastBounds = null
    Promise.resolve().then(() => constraints?.leave?.(surfaceId)).catch(noop)
    send('pointer_leave', SEAT_ID, surfaceId)
    frame()
    cursor_sync()
  }

  const motion = (x, y) => {
    if (pointer_focus === null) return null
    const constraint = constraint_of(pointer_focus)
    const previous = lastPointer ?? { x, y }
    const raw_dx = x - previous.x
    const raw_dy = y - previous.y
    if (constraint !== null && constraint.kind === 1) {
      lastPointer = { x, y }
      relative(raw_dx, raw_dy)
      return null
    }
    if (constraint !== null && constraint.kind === 2) {
      const point = clamp_to_region(constraint.region ?? null, x, y, lastBounds)
      const dx = point.x - previous.x
      const dy = point.y - previous.y
      lastPointer = { x: point.x, y: point.y }
      relative(dx, dy)
      const result = send('pointer_motion', SEAT_ID, timestamp(host), Math.round(point.x), Math.round(point.y))
      frame()
      return result
    }
    lastPointer = { x, y }
    relative(raw_dx, raw_dy)
    const result = send('pointer_motion', SEAT_ID, timestamp(host), Math.round(x), Math.round(y))
    frame()
    return result
  }

  const axis_source = (source) => {
    if (pointer_focus === null) return null
    const value = source_of({ source })
    emit_axis_source(value)
    return value
  }

  const axis_value120 = (number, value120) => {
    if (pointer_focus === null) return null
    if (has_value120) return send('pointer_axis_value120', SEAT_ID, number, Math.round(value120))
    return null
  }

  const axis_discrete = (number, discrete) => {
    if (pointer_focus === null) return null
    if (has_discrete) return send('pointer_axis_discrete', SEAT_ID, number, Math.round(discrete))
    return null
  }

  const axis = (value, number = 0, options = {}) => {
    if (pointer_focus === null) return null
    emit_axis_source(source_of(options))
    emit_axis_value(number, value, options)
    frame()
    return null
  }

  const scroll = (horizontal, vertical, options = {}) => {
    if (pointer_focus === null) return null
    emit_axis_source(source_of(options))
    if (vertical !== 0) emit_axis_value(0, vertical, options)
    if (horizontal !== 0) emit_axis_value(1, horizontal, options)
    frame()
    return null
  }

  const button = (number, pressed) => {
    const wheel = WHEELS.get(number)
    if (wheel !== undefined) {
      if (pressed) axis(wheel[1], wheel[0])
      return
    }
    if (pressed && lastState !== null) dismiss_grabs(lastState, pointer_focus)
    if (pointer_focus === null) return
    const code = BUTTONS.get(number) ?? 271 + number
    send('pointer_button', SEAT_ID, timestamp(host), code, pressed ? 1 : 0)
    frame()
  }

  const pointer_at = (state, x, y, over = undefined) => {
    lastState = state
    const target = target_for(state, x, y, over)
    if (target === null) {
      if (pointer_focus !== null) pointer_leave(pointer_focus)
      return
    }
    const scale = target_scale(state, target.id)
    let local_x = pixels_to_logical(x - target.x, scale)
    let local_y = pixels_to_logical(y - target.y, scale)
    lastBounds = { width: target.width ?? 0, height: target.height ?? 0 }
    const constraint = constraint_of(target.id)
    if (constraint !== null && constraint.kind === 2) {
      const point = clamp_to_region(constraint.region ?? null, local_x, local_y, lastBounds)
      local_x = point.x
      local_y = point.y
    }
    if (target.id !== pointer_focus) {
      if (pointer_focus !== null) pointer_leave(pointer_focus)
      pointer_enter(target.id, local_x, local_y)
      Promise.resolve().then(() => constraints?.enter?.(target.id, local_x, local_y)).catch(noop)
    }
    motion(local_x, local_y)
  }

  const forget_surface = (id) => {
    if (keyboard_focus === id) {
      send('keyboard_leave', SEAT_ID, id)
      keyboard_focus = null
    }
    if (pointer_focus === id) {
      send('pointer_leave', SEAT_ID, id)
      pointer_focus = null
      lastPointer = null
      lastBounds = null
      frame()
    }
    return null
  }

  const gesture = (name, ...args) => (pointer_focus === null ? null : send(name, ...args))
  const gesture_send = (name, ...args) => {
    if (gestures !== null && typeof gestures[name] === 'function') return gestures[name](...args)
    if (!has_gestures) return null
    return gesture(name, ...args)
  }
  const guarded = (run) => (pointer_focus === null ? null : run())
  const swipe_begin = (time = timestamp(host), fingers = 3) => guarded(() =>
    (gestures !== null ? gesture_send('swipe_begin', time, fingers)
      : gesture('gesture_swipe_begin', SEAT_ID, time, fingers)))
  const swipe_update = (time, dx, dy) => guarded(() =>
    (gestures !== null ? gesture_send('swipe_update', time, dx, dy)
      : gesture('gesture_swipe_update', SEAT_ID, time, to_fixed(dx), to_fixed(dy))))
  const swipe_end = (time = timestamp(host), cancelled = 0) => guarded(() =>
    (gestures !== null ? gesture_send('swipe_end', time, cancelled)
      : gesture('gesture_swipe_end', SEAT_ID, time, cancelled ? 1 : 0)))
  const pinch_begin = (time = timestamp(host), fingers = 2) => guarded(() =>
    (gestures !== null ? gesture_send('pinch_begin', time, fingers)
      : gesture('gesture_pinch_begin', SEAT_ID, time, fingers)))
  const pinch_update = (time, dx, dy, scale = 1, rotation = 0) => guarded(() =>
    (gestures !== null ? gesture_send('pinch_update', time, dx, dy, scale, rotation)
      : gesture('gesture_pinch_update', SEAT_ID, time, to_fixed(dx), to_fixed(dy), to_fixed(scale), to_fixed(rotation))))
  const pinch_end = (time = timestamp(host), cancelled = 0) => guarded(() =>
    (gestures !== null ? gesture_send('pinch_end', time, cancelled)
      : gesture('gesture_pinch_end', SEAT_ID, time, cancelled ? 1 : 0)))
  const hold_begin = (time = timestamp(host), fingers = 3) => guarded(() =>
    (gestures !== null ? gesture_send('hold_begin', time, fingers)
      : gesture('gesture_hold_begin', SEAT_ID, time, fingers)))
  const hold_end = (time = timestamp(host), cancelled = 0) => guarded(() =>
    (gestures !== null ? gesture_send('hold_end', time, cancelled)
      : gesture('gesture_hold_end', SEAT_ID, time, cancelled ? 1 : 0)))
  const touch_down = (surface, id, x, y, time = timestamp(host)) => {
    if (touch !== null && typeof touch.down === 'function') return touch.down(surface, id, x, y, time)
    if (!has_touch) return null
    return send('touch_down', SEAT_ID, surface, time, id, x, y)
  }
  const touch_motion = (id, x, y, time = timestamp(host)) => {
    if (touch !== null && typeof touch.motion === 'function') return touch.motion(id, x, y, time)
    if (!has_touch) return null
    return send('touch_motion', SEAT_ID, time, id, x, y)
  }
  const touch_up = (id, time = timestamp(host)) => {
    if (touch !== null && typeof touch.up === 'function') return touch.up(id, time)
    if (!has_touch) return null
    return send('touch_up', SEAT_ID, time, id)
  }
  const touch_frame = () => {
    if (touch !== null && typeof touch.frame === 'function') return touch.frame()
    if (!has_touch) return null
    return send('touch_frame', SEAT_ID)
  }
  const touch_cancel = () => {
    if (touch !== null && typeof touch.cancel === 'function') return touch.cancel()
    if (!has_touch) return null
    return send('touch_cancel', SEAT_ID)
  }
  const set_capabilities = (caps) => send('seat_capabilities', SEAT_ID, Number(caps) >>> 0)

  const repeat_info = (delay, interval) => {
    const info = repeat_info_of({ repeatDelay: delay, repeatInterval: interval })
    repeat = { delay: info.delay, interval: info.interval }
    if (has_repeat_info) return send('keyboard_repeat_info', SEAT_ID, info.rate, info.delay)
    return { ...repeat }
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
    scroll,
    frame,
    axis_source,
    axis_value120,
    axis_discrete,
    forget_surface,
    repeat_info,
    repeat_state: () => ({ ...repeat }),
    swipe_begin,
    swipe_update,
    swipe_end,
    pinch_begin,
    pinch_update,
    pinch_end,
    hold_begin,
    hold_end,
    touch_down,
    touch_motion,
    touch_up,
    touch_frame,
    touch_cancel,
    set_capabilities,
  }
}
