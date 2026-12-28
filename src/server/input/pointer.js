// input/pointer — pointer motion, buttons, scroll and warping per master.

import { EVENT_MASK, FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { button_event, motion_event } from 'rt:x11/server/protocol/events.js'
import { client_mask } from 'rt:x11/server/events.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import {
  active_pointer,
  claim_button,
  grabbed_button,
  grabbed_motion,
  pointer_frozen,
  pointer_motion_mask,
  pointer_owned_by,
  queue_pointer_event,
} from 'rt:x11/server/grabs.js'
import { mask_has, selection_matches } from 'rt:x11/server/ext/xinput-wire.js'
import { attached_source_id, is_core_master } from 'rt:x11/server/input/masters.js'
import { resolve_barrier_motion } from './barrier.js'
import { sync_pointer_focus as sync_engine_pointer_focus } from 'rt:x11/server/core/pointer-focus.js'
import { keyboard_mods, state_mask, wayland_focus } from './mods.js'
import { sync_pointer_cursor } from './cursor.js'
import { pointer_window, to_logical, to_physical } from './hit.js'
import { bind_state_aliases, event_master, keyboard_of, pointer_of, resolve_master } from './state.js'

export { pointer_window } from './hit.js'

const WAYLAND_SCROLL_BUTTONS = new Set([4, 5, 6, 7])
const DEFAULT_POINTER = Object.freeze({ deviceid: 2, sourceid: 4, master: true })
const DEFAULT_KEYBOARD = Object.freeze({ deviceid: 3, sourceid: 5, master: true })

const event_source_id = (source) => {
  if (source === null || source === undefined) return null
  if (typeof source === 'number') return source
  if (typeof source !== 'object') return null
  if (source.sourceid !== undefined && source.sourceid !== null) return source.sourceid
  if (source.id !== undefined && source.id !== null) return source.id
  return null
}

const device_for = (state, pair, source, keyboard) => {
  if (pair === null || pair === undefined) return keyboard ? DEFAULT_KEYBOARD : DEFAULT_POINTER
  const master_id = keyboard ? pair.keyboardId : pair.pointerId
  const shipped = event_source_id(source)
  const source_id = shipped !== null && shipped !== 0
    ? shipped
    : attached_source_id(state, pair, keyboard ? 'keyboard' : 'pointer')
  return { deviceid: master_id, sourceid: source_id, master: true }
}

export const pointer_device = (state, source = null, master = null) =>
  device_for(state, event_master(state, source, master), source, false)

export const keyboard_device = (state, source = null, master = null) =>
  device_for(state, event_master(state, source, master), source, true)

const wayland_seat = (state) => state.waylandSeat ?? null

const wayland_pointer = (state, window = null, master = null) => {
  if (!is_core_master(state, master)) return
  const seat = wayland_seat(state)
  if (seat === null) return
  const pointer = pointer_of(state, master) ?? state.input.pointer
  const point = to_logical(state, pointer.x, pointer.y)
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

export const wayland_scroll = (state, horizontal, vertical) => {
  const seat = wayland_seat(state)
  if (seat === null) return
  if (typeof seat.scroll === 'function') return seat.scroll(horizontal, vertical)
  if (vertical !== 0) seat.axis(vertical, 0)
  if (horizontal !== 0) seat.axis(horizontal, 1)
}

const wayland_scroll_event = (state, horizontal, vertical, master = null) => {
  if (!is_core_master(state, master)) return
  wayland_scroll(state, horizontal, vertical)
}

const sync_focus = (state, options = {}) => {
  const hook = state.hooks?.input?.sync_pointer_focus
  return typeof hook === 'function' ? hook(state, options) : sync_engine_pointer_focus(state, options)
}

const ancestors = (state, window) => {
  const chain = []
  let current = window
  while (current !== undefined && current !== null) {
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

const xi2_bits = (mask) =>
  XI2_BIT.flatMap(([core, bit]) => ((mask & core) !== 0 ? [bit] : []))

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
  if (start === undefined || start === null) return
  const pair = device === null || device === undefined ? null : event_master(state, device, null)
  if (!is_core_master(state, pair)) return
  const chain = ancestors(state, start)
  const bits = xi2_bits(mask)
  for (const client of state.clients) {
    if (client.closed) continue
    for (let index = 0; index < chain.length; index++) {
      const window = chain[index]
      const selected = client_mask(window, client)
      if ((selected & mask) !== 0) {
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
  const pointer = pointer_of(state, master) ?? state.input.pointer
  const { x, y } = pointer
  const point = to_logical(state, x, y)
  const root = state.resources.get(state.screen.root)
  const origin = absolute_position(state, eventWindow)
  return {
    time: state.time,
    root: root.id,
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

const confine_bounds = (state, master = null) => {
  const grab = active_pointer(state, master)
  const pointer = pointer_of(state, master) ?? state.input.pointer
  const id = grab?.confineTo || pointer?.confineTo || 0
  if (id === 0) return null
  const window = state.resources.get(id)
  if (window === undefined || window === null || !window.mapped) return null
  const origin = absolute_position(state, window)
  return { left: origin.x, top: origin.y, right: origin.x + window.width - 1, bottom: origin.y + window.height - 1 }
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))

const confine_point = (state, x, y, master = null) => {
  const bounds = confine_bounds(state, master)
  if (bounds === null) return { x, y }
  const point = to_logical(state, x, y)
  const bounded = {
    x: clamp(point.x, bounds.left, bounds.right),
    y: clamp(point.y, bounds.top, bounds.bottom),
  }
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

const deliver_motion = (state, window, device, master = null) => {
  const grab = active_pointer(state, master)
  if (grab !== null && !pointer_owned_by(state, grab, window)) {
    grabbed_motion(state, grab, state_mask(state, master), device, master)
    return
  }
  deliver_propagating(state, window, pointer_motion_mask(state, master), (client, target, seq, child) =>
    motion_event(seq, pointer_fields(state, target, child, master), client.little), device)
}

export const apply_motion = (state, x, y, dx = null, dy = null, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const pointer = pointer_of(state, pair) ?? state.input.pointer
  const rawDx = dx ?? x - pointer.x
  const rawDy = dy ?? y - pointer.y
  const device = pointer_device(state, source, pair)
  const bounded = confine_point(state, clamp(x, 0, state.screen.width - 1), clamp(y, 0, state.screen.height - 1), pair)
  const from = { x: pointer.x, y: pointer.y }
  const resolved = resolve_barrier_motion(state, pair, from, bounded, device)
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
    type: 'motion', x: point.x, y: point.y, dx: rawDx, dy: rawDy,
    deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
  })
  wayland_pointer(state, window, pair)
}

export const scroll = (state, horizontal, vertical, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const device = pointer_device(state, source, pair)
  const key = `${pair.pointerId}:${device.sourceid}`
  const values = state.input.scrollValues.get(key) ?? state.input.scrollValues.get(device.sourceid) ?? { horizontal: 0, vertical: 0 }
  values.horizontal += horizontal
  values.vertical += vertical
  state.input.scrollValues.set(key, values)
  const valuators = []
  if (vertical !== 0) valuators.push({ number: 2, value: values.vertical })
  if (horizontal !== 0) valuators.push({ number: 3, value: values.horizontal })
  xi_notify(state, {
    type: 'scroll', horizontal, vertical, valuators,
    deviceid: device.deviceid, sourceid: device.sourceid, master: device.master, time: state.time,
  })
  wayland_scroll_event(state, horizontal, vertical, pair)
}

const active_button_wins = (state, number, pressed, window, device, master = null) => {
  const grab = active_pointer(state, master)
  if (grab === null) return null
  if (grab.ownerEvents && window !== null && window.owner === grab.client.id) return null
  grabbed_button(state, grab, number, pressed, state_mask(state, master), device, master)
  return grab
}

export const deliver_button = (state, window, number, pressed, device, master = null) => {
  const mask = pressed ? EVENT_MASK.ButtonPress : EVENT_MASK.ButtonRelease
  deliver_propagating(state, window, mask, (client, target, seq, child) =>
    button_event(pressed ? 4 : 5, seq, { ...pointer_fields(state, target, child, master), keycode: number }, client.little), device)
}

const route_button = (state, window, number, pressed, device, master = null) => {
  const active = active_button_wins(state, number, pressed, window, device, master)
  if (active !== null) return active.source === 'xi2'
  const claimed = claim_button(state, {
    code: number,
    pressed,
    modifiers: keyboard_mods(state, master).effective,
    focus: window,
    stateMask: state_mask(state, master),
    device,
  }, master)
  if (claimed) return resolve_master(state, master)?.grabs?.button?.source === 'xi2'
  deliver_button(state, window, number, pressed, device, master)
  return false
}

const mapped_button = (state, number) => {
  const map = state.pointerMap
  if (map === null || map === undefined) return number
  const mapped = map[number - 1]
  return mapped === undefined ? number : mapped
}

export const apply_button = (state, number, pressed, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const mapped = mapped_button(state, number)
  if (mapped === 0) return
  sync_focus(state, { master: pair })
  const bit = 1 << (mapped - 1)
  const pointer = pointer_of(state, pair) ?? state.input.pointer
  pointer.buttons = pressed ? pointer.buttons | bit : pointer.buttons & ~bit
  const device = pointer_device(state, source, pair)
  const skip_xi = route_button(state, pointer_window(state, pair), mapped, pressed, device, pair)
  if (!skip_xi) {
    xi_notify(state, {
      type: 'button', pressed, button: mapped,
      deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
    })
  }
  wayland_button(state, mapped, pressed, source, pair)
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
  const point = to_physical(state, x, y)
  const bounded = confine_point(state, point.x, point.y, pair)
  motion(state, bounded.x, bounded.y, null, null, null, pair)
}
