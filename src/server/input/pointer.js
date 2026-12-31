import { EVENT_MASK, FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { button_event, motion_event } from 'rt:x11/server/protocol/events.js'
import { client_mask } from 'rt:x11/server/events.js'
import { absolute_position, child_at } from 'rt:x11/server/windows.js'
import {
  active_pointer,
  claim_button,
  grabbed_button,
  grabbed_motion,
  pointer_frozen,
  pointer_owned_by,
  queue_pointer_event,
} from 'rt:x11/server/grabs.js'
import { mask_has, selection_matches } from 'rt:x11/server/ext/xinput-wire.js'
import { attached_source_id, is_core_master } from 'rt:x11/server/input/masters.js'
import { resolve_barrier_motion } from './barrier.js'
import { sync_pointer_focus as sync_engine_pointer_focus } from 'rt:x11/server/core/pointer-focus.js'
import { keyboard_mods, state_mask, wayland_focus, wayland_seat } from './mods.js'
import { clamp } from '../numeric.js'
import { sync_pointer_cursor } from './cursor.js'
import { pointer_window, to_logical, to_physical } from './hit.js'
import { bind_state_aliases, event_master, keyboard_of, pointer_of, resolve_master } from './state.js'
export { pointer_window } from './hit.js'
const WAYLAND_SCROLL_BUTTONS = new Set([4, 5, 6, 7])
const DEFAULT_POINTER = Object.freeze({ deviceid: 2, sourceid: 4, master: true })
const DEFAULT_KEYBOARD = Object.freeze({ deviceid: 3, sourceid: 5, master: true })
const event_source_id = (source) => {
  if (source == null) return null
  if (typeof source === 'number') return source
  if (typeof source !== 'object') return null
  return source.sourceid ?? source.id ?? null
}
const device_for = (state, pair, source, keyboard) => {
  if (pair == null) return keyboard ? DEFAULT_KEYBOARD : DEFAULT_POINTER
  const shipped = event_source_id(source),
    source_id = shipped !== null && shipped !== 0
      ? shipped
      : attached_source_id(state, pair, keyboard ? 'keyboard' : 'pointer')
  return { deviceid: keyboard ? pair.keyboardId : pair.pointerId, sourceid: source_id, master: true }
}
export const pointer_device = (state, source = null, master = null) =>
  device_for(state, event_master(state, source, master), source, false)
export const keyboard_device = (state, source = null, master = null) =>
  device_for(state, event_master(state, source, master), source, true)
const wayland_pointer = (state, window = null, master = null) => {
  if (!is_core_master(state, master)) return
  const seat = wayland_seat(state)
  if (seat === null) return
  const pointer = pointer_of(state, master) ?? state.input.pointer, point = to_logical(state, pointer.x, pointer.y)
  const over = window ?? pointer_window(state, master)
  seat.pointer_at(state, point.x, point.y, over)
  if (keyboard_of(state, master)?.focus === FOCUS.PointerRoot) wayland_focus(state, over, master)
}
const wayland_button = (state, number, pressed, source, master = null) => {
  if (!is_core_master(state, master)) return
  const seat = wayland_seat(state)
  if (seat === null) return
  if (source !== null && WAYLAND_SCROLL_BUTTONS.has(number)) return
  seat.button(number, pressed)
}
const wayland_scroll = (state, horizontal, vertical) => {
  const seat = wayland_seat(state)
  if (seat === null) return
  if (typeof seat.scroll === 'function') return seat.scroll(horizontal, vertical)
  if (vertical !== 0) seat.axis(vertical, 0)
  if (horizontal !== 0) seat.axis(horizontal, 1)
}
const sync_focus = (state, options = {}) => {
  const hook = state.hooks?.input?.sync_pointer_focus
  return typeof hook === 'function' ? hook(state, options) : sync_engine_pointer_focus(state, options)
}
const ancestors = (state, window) => {
  const chain = []
  let current = window
  while (current != null) {
    chain.push(current)
    current = current.parent === 0 ? null : state.resources.get(current.parent)
  }
  return chain
}
const XI2_BIT = Object.freeze([
  [EVENT_MASK.KeyPress, 2],
  [EVENT_MASK.KeyRelease, 3],
  [EVENT_MASK.ButtonPress, 4],
  [EVENT_MASK.ButtonRelease, 5],
  [EVENT_MASK.PointerMotion, 6],
  [EVENT_MASK.ButtonMotion, 6],
])
const BUTTON_MOTION_BITS = Object.freeze([
  EVENT_MASK.Button1Motion,
  EVENT_MASK.Button2Motion,
  EVENT_MASK.Button3Motion,
  EVENT_MASK.Button4Motion,
  EVENT_MASK.Button5Motion,
])
const motion_mask = (state, master = null) => {
  const pointer = pointer_of(state, master) ?? state.input.pointer, buttons = pointer.buttons ?? 0
  let mask = EVENT_MASK.PointerMotion
  if (buttons === 0) return mask
  mask |= EVENT_MASK.ButtonMotion
  for (let index = 0; index < BUTTON_MOTION_BITS.length; index++) {
    if ((buttons & (1 << (index + 1))) !== 0) mask |= BUTTON_MOTION_BITS[index]
  }
  return mask
}
const xi2_bits = (mask) => XI2_BIT.flatMap(([core, bit]) => ((mask & core) !== 0 ? [bit] : []))
const xi2_selected = (state, client, chain, depth, bits, device) => {
  const selections = state.xiSelections
  if (bits.length === 0 || selections === undefined) return false
  for (let index = 0; index <= depth; index++) {
    const masks = selections.get(`${client.id}:${chain[index].id}`)
    if (masks === undefined) continue
    for (const [key, words] of masks) {
      if (!selection_matches(key, device)) continue
      if (bits.some((bit) => mask_has(words, bit))) return true
    }
  }
  return false
}
export const deliver_propagating = (state, start, mask, build, device = DEFAULT_POINTER) => {
  if (start == null) return
  const pair = device == null ? null : event_master(state, device, null)
  if (!is_core_master(state, pair)) return
  const chain = ancestors(state, start), bits = xi2_bits(mask)
  for (const client of state.clients) {
    if (client.closed) continue
    for (let index = 0; index < chain.length; index++) {
      const window = chain[index]
      if ((client_mask(window, client) & mask) !== 0) {
        if (xi2_selected(state, client, chain, index, bits, device)) break
        const child = index > 0 ? chain[index - 1].id : 0
        client.out.push(build(client, window, client.sequence & 0xffff, child))
        break
      }
      if ((window.attributes.dontPropagate & mask) !== 0) break
    }
  }
}
export const pointer_fields = (state, eventWindow, child = 0, master = null) => {
  const pointer = pointer_of(state, master) ?? state.input.pointer, point = to_logical(state, pointer.x, pointer.y)
  const origin = absolute_position(state, eventWindow)
  return {
    time: state.time,
    root: state.screen.root,
    event: eventWindow.id,
    child,
    rootX: point.x,
    rootY: point.y,
    eventX: point.x - origin.x,
    eventY: point.y - origin.y,
    state: state_mask(state, master),
    sameScreen: true,
  }
}
export const xi_notify = (state, event) => {
  if (typeof state.xiDeliver === 'function') state.xiDeliver(event)
}
const child_under = (state, window, master = null) => {
  const pointer = pointer_of(state, master) ?? state.input.pointer, point = to_logical(state, pointer.x, pointer.y)
  const origin = absolute_position(state, window)
  return child_at(state, window, point.x - origin.x, point.y - origin.y)
}
const confine_bounds = (state, master = null) => {
  const grab = active_pointer(state, master)
  const pointer = pointer_of(state, master) ?? state.input.pointer, id = grab?.confineTo || pointer?.confineTo || 0
  if (id === 0) return null
  const window = state.resources.get(id)
  if (window == null || !window.mapped) return null
  const origin = absolute_position(state, window)
  return { left: origin.x, top: origin.y, right: origin.x + window.width - 1, bottom: origin.y + window.height - 1 }
}
const confine_point = (state, x, y, master = null) => {
  const bounds = confine_bounds(state, master)
  if (bounds === null) return { x, y }
  const point = to_logical(state, x, y)
  const bounded = { x: clamp(point.x, bounds.left, bounds.right), y: clamp(point.y, bounds.top, bounds.bottom) }
  if (bounded.x === point.x && bounded.y === point.y) return { x, y }
  return to_physical(state, bounded.x, bounded.y)
}
const touch_mru = (state, pair) => {
  state.input.mruCounter = (state.input.mruCounter ?? 0) + 1
  pair.mru = state.input.mruCounter
}
export const motion = (state, x, y, dx = null, dy = null, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  if (pointer_frozen(state, pair)) return queue_pointer_event(state, { kind: 'motion', x, y, dx, dy, source }, pair)
  apply_motion(state, x, y, dx, dy, source, pair)
}
const implicit_motion = (state, grab, device, master) => {
  const window = state.resources.get(grab.window), client = grab.client
  if (window == null || window.type !== 'window' || client == null || client.closed === true) return
  const mask = motion_mask(state, master)
  if ((client_mask(window, client) & mask) === 0) return
  if (xi2_selected(state, client, [window], 0, xi2_bits(mask), device)) return
  const fields = pointer_fields(state, window, child_under(state, window, master), master)
  client.out.push(motion_event(client.sequence & 0xffff, fields, client.little))
}
const grabbed_core_motion = (state, grab, device, master) => {
  if (grab.source === 'xi2') {
    grabbed_motion(state, grab, state_mask(state, master), device, master)
    return
  }
  if (!is_core_master(state, master) || (grab.eventMask & motion_mask(state, master)) === 0) return
  const window = state.resources.get(grab.window), client = grab.client
  if (window == null || window.type !== 'window' || client == null || client.closed === true) return
  const fields = pointer_fields(state, window, child_under(state, window, master), master)
  client.out.push(motion_event(client.sequence & 0xffff, fields, client.little))
}
const deliver_motion = (state, window, device, master = null) => {
  const grab = active_pointer(state, master)
  if (grab !== null) {
    if (grab.implicit === true) return implicit_motion(state, grab, device, master)
    if (!pointer_owned_by(state, grab, window)) return grabbed_core_motion(state, grab, device, master)
  }
  deliver_propagating(
    state,
    window,
    motion_mask(state, master),
    (client, target, seq, child) => motion_event(seq, pointer_fields(state, target, child, master), client.little),
    device,
  )
}
export const apply_motion = (state, x, y, dx = null, dy = null, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const pointer = pointer_of(state, pair) ?? state.input.pointer, rawDx = dx ?? x - pointer.x
  const rawDy = dy ?? y - pointer.y, device = pointer_device(state, source, pair)
  const bounded = confine_point(state, clamp(x, 0, state.screen.width - 1), clamp(y, 0, state.screen.height - 1), pair)
  const resolved = resolve_barrier_motion(state, pair, { x: pointer.x, y: pointer.y }, bounded, device)
  pointer.x = resolved.x
  pointer.y = resolved.y
  touch_mru(state, pair)
  const point = to_logical(state, pointer.x, pointer.y)
  sync_focus(state, { master: pair })
  const window = pointer_window(state, pair)
  deliver_motion(state, window, device, pair)
  const tracked = pointer.window == null ? null : state.resources.get(pointer.window) ?? null
  sync_pointer_cursor(state, tracked ?? window, pair)
  xi_notify(state, {
    type: 'motion',
    x: point.x,
    y: point.y,
    dx: rawDx,
    dy: rawDy,
    deviceid: device.deviceid,
    sourceid: device.sourceid,
    master: device.master,
  })
  wayland_pointer(state, window, pair)
}
export const scroll = (state, horizontal, vertical, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const device = pointer_device(state, source, pair), key = `${pair.pointerId}:${device.sourceid}`
  const values = state.input.scrollValues.get(key) ?? state.input.scrollValues.get(device.sourceid) ??
    { horizontal: 0, vertical: 0 }
  values.horizontal += horizontal
  values.vertical += vertical
  state.input.scrollValues.set(key, values)
  const valuators = []
  if (vertical !== 0) valuators.push({ number: 2, value: values.vertical })
  if (horizontal !== 0) valuators.push({ number: 3, value: values.horizontal })
  xi_notify(state, {
    type: 'scroll',
    horizontal,
    vertical,
    valuators,
    deviceid: device.deviceid,
    sourceid: device.sourceid,
    master: device.master,
    time: state.time,
  })
  if (is_core_master(state, pair)) wayland_scroll(state, horizontal, vertical)
}
const implicit_button = (state, grab, number, pressed, device, master) => {
  const window = state.resources.get(grab.window), client = grab.client
  if (window == null || window.type !== 'window' || client == null || client.closed === true) return
  const mask = pressed ? EVENT_MASK.ButtonPress : EVENT_MASK.ButtonRelease
  if ((client_mask(window, client) & mask) === 0) return
  if (xi2_selected(state, client, [window], 0, xi2_bits(mask), device)) return
  const fields = pointer_fields(state, window, child_under(state, window, master), master)
  client.out.push(button_event(
    pressed ? 4 : 5,
    client.sequence & 0xffff,
    { ...fields, keycode: number },
    client.little,
  ))
}
const active_button_wins = (state, number, pressed, window, device, master = null) => {
  const grab = active_pointer(state, master)
  if (grab === null) return null
  if (grab.implicit === true) {
    implicit_button(state, grab, number, pressed, device, master)
    return grab
  }
  if (grab.ownerEvents && window !== null && window.owner === grab.client.id) return null
  grabbed_button(state, grab, number, pressed, state_mask(state, master), device, master)
  return grab
}
export const deliver_button = (state, window, number, pressed, device, master = null) => {
  const mask = pressed ? EVENT_MASK.ButtonPress : EVENT_MASK.ButtonRelease
  deliver_propagating(
    state,
    window,
    mask,
    (client, target, seq, child) =>
      button_event(
        pressed ? 4 : 5,
        seq,
        { ...pointer_fields(state, target, child, master), keycode: number },
        client.little,
      ),
    device,
  )
}
const begin_implicit_grab = (state, start, device, master = null) => {
  if (start == null) return
  const pair = resolve_master(state, master)
  if (pair == null || pair.grabs == null || active_pointer(state, pair) !== null) return
  const chain = ancestors(state, start), bits = xi2_bits(EVENT_MASK.ButtonPress)
  for (let index = 0; index < chain.length; index++) {
    const window = chain[index]
    let client = null
    for (const candidate of state.clients) {
      if (candidate.closed) continue
      if (xi2_selected(state, candidate, chain, index, bits, device)) {
        client = candidate
        break
      }
    }
    if (client === null) {
      for (const candidate of state.clients) {
        if (candidate.closed) continue
        if ((client_mask(window, candidate) & EVENT_MASK.ButtonPress) !== 0) {
          client = candidate
          break
        }
      }
    }
    if (client !== null) {
      pair.grabs.pointer = {
        client,
        window: window.id,
        ownerEvents: false,
        eventMask: client_mask(window, client),
        pointerMode: 0,
        keyboardMode: 1,
        time: state.time >>> 0,
        confineTo: 0,
        cursor: 0,
        deviceid: device?.deviceid,
        implicit: true,
      }
      return
    }
    if ((window.attributes.dontPropagate & EVENT_MASK.ButtonPress) !== 0) break
  }
}
const end_implicit_grab = (state, master = null) => {
  const pair = resolve_master(state, master)
  if (pair?.grabs?.pointer?.implicit === true) pair.grabs.pointer = null
}
const route_button = (state, window, number, pressed, device, master = null) => {
  const active = active_button_wins(state, number, pressed, window, device, master)
  if (active !== null) return { skip_xi: active.source === 'xi2' && active.implicit !== true }
  const claimed = claim_button(state, {
    code: number,
    pressed,
    modifiers: keyboard_mods(state, master).effective,
    focus: window,
    stateMask: state_mask(state, master),
    device,
  }, master)
  if (claimed) return { skip_xi: true }
  deliver_button(state, window, number, pressed, device, master)
  return { skip_xi: false, delivered: true }
}
const mapped_button = (state, number) => {
  const map = state.pointerMap
  if (map == null) return number
  return map[number - 1] ?? number
}
export const apply_button = (state, number, pressed, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const mapped = mapped_button(state, number)
  if (mapped === 0) return
  sync_focus(state, { master: pair })
  const bit = 1 << mapped, pointer = pointer_of(state, pair) ?? state.input.pointer
  const device = pointer_device(state, source, pair), window = pointer_window(state, pair)
  const route = route_button(state, window, mapped, pressed, device, pair)
  if (!route.skip_xi) {
    xi_notify(state, {
      type: 'button',
      pressed,
      button: mapped,
      deviceid: device.deviceid,
      sourceid: device.sourceid,
      master: device.master,
    })
  }
  if (pressed && route.delivered === true) begin_implicit_grab(state, window, device, pair)
  pointer.buttons = pressed ? pointer.buttons | bit : pointer.buttons & ~bit
  if (!pressed && pointer.buttons === 0) end_implicit_grab(state, pair)
  wayland_button(state, mapped, pressed, source, pair)
}
export const replay_button = (state, number, device, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, null, master)
  if (pair === null) return
  const pointer = pointer_of(state, pair) ?? state.input.pointer, bit = 1 << number
  const held = pointer.buttons ?? 0
  pointer.buttons = held & ~bit
  const window = pointer_window(state, pair)
  deliver_button(state, window, number, true, device, pair)
  xi_notify(state, {
    type: 'button',
    pressed: true,
    button: number,
    deviceid: device.deviceid,
    sourceid: device.sourceid,
    master: device.master,
  })
  pointer.buttons = held
  begin_implicit_grab(state, window, device, pair)
}
export const button = (state, number, pressed, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  if (pointer_frozen(state, pair)) return queue_pointer_event(state, { kind: 'button', number, pressed, source }, pair)
  apply_button(state, number, pressed, source, pair)
}
export const warp = (state, x, y, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, null, master)
  if (pair === null) return
  const point = to_physical(state, x, y), bounded = confine_point(state, point.x, point.y, pair)
  motion(state, bounded.x, bounded.y, null, null, null, pair)
}
