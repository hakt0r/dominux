// input — pointer/keyboard state, hit testing and core input event delivery.

import { ALLOW, EVENT_MASK, FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { XKB_STATE } from 'rt:x11/server/protocol/xkb.js'
import { button_event, key_event, motion_event } from 'rt:x11/server/protocol/events.js'
import { client_mask } from 'rt:x11/server/events.js'
import {
  active_keyboard,
  active_pointer,
  claim_button,
  claim_key,
  create_grabs,
  grabbed_button,
  grabbed_key,
  grabbed_motion,
  pointer_frozen,
  pointer_frozen_for,
  pointer_owned_by,
  queue_pointer_event,
  replay_keyboard as release_replay_keyboard,
  replay_pointer as release_replay_pointer,
  thaw_pointer,
} from 'rt:x11/server/grabs.js'
import { is_modifier } from 'rt:x11/server/keymap.js'
import { set_cursor } from '../backend/cursor.js'
import { apply_cursor } from 'rt:x11/server/core/cursor.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import { trace } from './trace.js'

const DEFAULT_REPEAT_DELAY = 660
const DEFAULT_REPEAT_INTERVAL = 40

const wayland_seat = (state) => state.waylandSeat ?? null

const wayland_modifiers = (state) => {
  const seat = wayland_seat(state)
  if (seat === null) return
  const mods = keyboard_mods(state)
  seat.modifiers(mods.base, mods.latched, mods.locked, mods.group)
}

const wayland_focus = (state, window) => {
  const seat = wayland_seat(state)
  if (seat === null) return
  const before = seat.keyboard_surface()
  seat.focus_window(state, window)
  const after = seat.keyboard_surface()
  if (after !== before && after !== null) wayland_modifiers(state)
}

const wayland_pointer = (state, window = null) => {
  const seat = wayland_seat(state)
  if (seat === null) return
  seat.pointer_at(state, state.input.pointer.x, state.input.pointer.y)
  if (state.input.keyboard.focus === FOCUS.PointerRoot) wayland_focus(state, window ?? pointer_window(state))
}

export const create_input = (screen) => ({
  pointer: {
    x: Math.floor(screen.width / 2),
    y: Math.floor(screen.height / 2),
    buttons: 0,
    child: 0,
  },
  keyboard: {
    focus: FOCUS.PointerRoot,
    revertTo: 0,
    keycode: 0,
    shift: false,
    lock: false,
    control: false,
    mod1: false,
    mod2: false,
    mod3: false,
    mod4: false,
    mod5: false,
    latchedMods: 0,
    lockedMods: 0,
    group: 0,
    lockedGroup: 0,
    repeatDelay: DEFAULT_REPEAT_DELAY,
    repeatInterval: DEFAULT_REPEAT_INTERVAL,
    repeatRate: Math.round(1000 / DEFAULT_REPEAT_INTERVAL),
    repeatEnabled: true,
    leds: 0,
  },
  keysDown: new Set(),
  repeatTimers: new Map(),
  grabs: create_grabs(),
  devices: [
    { id: 2, name: 'Virtual core pointer', use: 'master', type: 'pointer', attachment: 0, enabled: true, buttons: 5, axes: 2, scroll: true },
    { id: 3, name: 'Virtual core keyboard', use: 'master', type: 'keyboard', attachment: 0, enabled: true },
    { id: 4, name: 'dominux evdev pointer', use: 'slave', type: 'pointer', attachment: 2, enabled: true, buttons: 5, axes: 2, scroll: true },
    { id: 5, name: 'dominux evdev keyboard', use: 'slave', type: 'keyboard', attachment: 3, enabled: true },
  ],
  evdev: [],
})

export const device_by_id = (state, id) => state.input.devices.find((device) => device.id === id) ?? null

export const pointer_window = (state) => {
  const root = state.resources.get(state.screen.root)
  if (root === undefined || root === null) return null
  const point = to_logical(state, state.input.pointer.x, state.input.pointer.y)
  return deepest_at(state, root, point.x, point.y) ?? root
}

const deepest_at = (state, window, x, y) => {
  if (window === undefined || window === null) return null
  for (let i = window.children.length - 1; i >= 0; i--) {
    const child = state.resources.get(window.children[i])
    // InputOnly windows take part in pointer picking; they are only invisible.
    if (child === undefined || !child.mapped) continue
    const left = child.x
    const top = child.y
    if (x < left || y < top || x >= left + child.width || y >= top + child.height) continue
    return deepest_at(state, child, x - left, y - top) ?? child
  }
  return window
}


export const keyboard_state = (state) => {
  const mods = keyboard_mods(state)
  return {
    mods: mods.effective,
    baseMods: mods.base,
    latchedMods: mods.latched,
    lockedMods: mods.locked,
    group: mods.group,
    lockedGroup: mods.lockedGroup,
    baseGroup: 0,
    latchedGroup: 0,
    compatState: 0,
    grabMods: mods.effective,
    compatGrabMods: 0,
    lookupMods: mods.effective,
    compatLookupMods: 0,
    ptrBtnState: state.input.pointer.buttons,
  }
}

export const keyboard_control = (state) =>
  state.keyboardControl ?? (state.keyboardControl = {
    keyClickPercent: 50,
    bellPercent: 50,
    bellPitch: 400,
    bellDuration: 100,
    ledMode: 0,
  })

export const keyboard_mods = (state) => {
  const keyboard = state.input.keyboard
  const base = (keyboard.shift ? 0x01 : 0) | (keyboard.control ? 0x04 : 0) |
    (keyboard.mod1 ? 0x08 : 0) | (keyboard.mod2 ? 0x10 : 0) | (keyboard.mod3 ? 0x20 : 0) |
    (keyboard.mod4 ? 0x40 : 0) | (keyboard.mod5 ? 0x80 : 0)
  const latched = keyboard.latchedMods & 0xff
  const locked = keyboard.lockedMods & 0xff
  return {
    base,
    latched,
    locked,
    effective: (base | latched | locked) & 0xff,
    group: keyboard.group & 0xff,
    lockedGroup: keyboard.lockedGroup & 0xff,
  }
}

export const state_mask = (state) => {
  const buttons = state.input.pointer.buttons
  let mask = 0
  for (let button = 0; button < 5; button++) if (buttons & (1 << button)) mask |= 1 << (8 + button)
  return mask | keyboard_mods(state).effective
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

// A client that selected XI2 events for a device must not also see the core
// event: Xorg stops core delivery to that client, and a toolkit that receives
// both types types every keystroke twice.
const XI2_BIT = Object.freeze([
  [EVENT_MASK.KeyPress, 1 << 2],
  [EVENT_MASK.KeyRelease, 1 << 3],
  [EVENT_MASK.ButtonPress, 1 << 4],
  [EVENT_MASK.ButtonRelease, 1 << 5],
  [EVENT_MASK.PointerMotion, 1 << 6],
  [EVENT_MASK.ButtonMotion, 1 << 6],
])

const xi2_bits = (mask) =>
  XI2_BIT.reduce((bits, [core, bit]) => ((mask & core) !== 0 ? bits | bit : bits), 0)

const xi2_selected = (state, client, chain, depth, bits) => {
  const selections = state.xiSelections
  if (bits === 0 || selections === undefined) return false
  for (let index = 0; index <= depth; index++) {
    const masks = selections.get(`${client.id}:${chain[index].id}`)
    if (masks === undefined) continue
    for (const words of masks.values()) {
      if (((words[0] ?? 0) & bits) !== 0) return true
    }
  }
  return false
}

const deliver_propagating = (state, start, mask, build) => {
  if (start === undefined || start === null) return
  const chain = ancestors(state, start)
  const bits = xi2_bits(mask)
  for (const client of state.clients) {
    if (client.closed) continue
    for (let index = 0; index < chain.length; index++) {
      const window = chain[index]
      const selected = client_mask(window, client)
      if ((selected & mask) !== 0) {
        if (xi2_selected(state, client, chain, index, bits)) break
        const child = index > 0 ? chain[index - 1].id : 0
        client.out.push(build(client, window, client.sequence & 0xffff, child))
        break
      }
      if ((window.attributes.dontPropagate & mask) !== 0) break
    }
  }
}

const pointer_fields = (state, eventWindow, child = 0) => {
  const { x, y } = state.input.pointer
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
    state: state_mask(state),
    sameScreen: true,
  }
}

const xi_notify = (state, event) => {
  if (typeof state.xiDeliver === 'function') state.xiDeliver(event)
}

const owned_cursor = (state, window) => {
  for (let current = window; current !== null && current !== undefined; current = state.resources.get(current.parent)) {
    if (current.attributes?.cursor !== undefined && current.attributes.cursor !== 0) return current.attributes.cursor
    if (current.parent === 0) break
  }
  return 0
}

const grab_cursor = (state) => {
  const grab = active_pointer(state)
  return grab === null ? 0 : grab.cursor
}

export const sync_pointer_cursor = (state, window = pointer_window(state)) => {
  const id = grab_cursor(state) || owned_cursor(state, window)
  trace('cursor/sync', () => ({ id, previous: state.pointerCursor, window: window?.id ?? 0 }))
  if (state.pointerCursor === id) return
  state.pointerCursor = id
  if (id === 0) set_cursor(state, 'default')
  else apply_cursor(state, state.resources.get(id) ?? null)
}

const to_logical = (state, x, y) => state.view?.active === true ? state.view.toLogical(x, y) : { x, y }

const to_physical = (state, x, y) => state.view?.active === true ? state.view.toPhysical(x, y) : { x, y }

export const motion = (state, x, y) => {
  if (pointer_frozen(state)) return queue_pointer_event(state, { kind: 'motion', x, y })
  apply_motion(state, x, y)
}

const deliver_motion = (state, window) => {
  const grab = active_pointer(state)
  if (grab !== null && !pointer_owned_by(state, grab, window)) {
    grabbed_motion(state, grab, state_mask(state))
    return
  }
  deliver_propagating(state, window, EVENT_MASK.PointerMotion | EVENT_MASK.ButtonMotion, (client, target, seq, child) =>
    motion_event(seq, pointer_fields(state, target, child), client.little))
}

const apply_motion = (state, x, y) => {
  state.input.pointer.x = clamp(x, 0, state.screen.width - 1)
  state.input.pointer.y = clamp(y, 0, state.screen.height - 1)
  const point = to_logical(state, x, y)
  const window = pointer_window(state)
  deliver_motion(state, window)
  sync_pointer_cursor(state, window)
  xi_notify(state, { type: 'motion', x: point.x, y: point.y, deviceid: 2 })
  wayland_pointer(state, window)
}

const active_button_wins = (state, number, pressed, window) => {
  const grab = active_pointer(state)
  if (grab === null) return false
  if (grab.ownerEvents && window !== null && window.owner === grab.client.id) return false
  grabbed_button(state, grab, number, pressed, state_mask(state))
  return true
}

const deliver_button = (state, window, number, pressed) => {
  const mask = pressed ? EVENT_MASK.ButtonPress : EVENT_MASK.ButtonRelease
  deliver_propagating(state, window, mask, (client, target, seq, child) =>
    button_event(pressed ? 4 : 5, seq, { ...pointer_fields(state, target, child), keycode: number }, client.little))
}

const route_button = (state, window, number, pressed) => {
  if (active_button_wins(state, number, pressed, window)) return
  const claimed = claim_button(state, {
    code: number,
    pressed,
    modifiers: keyboard_mods(state).effective,
    focus: window,
    stateMask: state_mask(state),
  })
  if (claimed) return
  deliver_button(state, window, number, pressed)
}

const THAW_POINTER = new Set([ALLOW.AsyncPointer, ALLOW.SyncPointer, ALLOW.AsyncBoth, ALLOW.SyncBoth])

export const allow_events = (state, client, mode) => {
  if (mode === ALLOW.ReplayPointer) replay_pointer(state, client)
  else if (mode === ALLOW.ReplayKeyboard) replay_keyboard(state, client)
  else if (THAW_POINTER.has(mode) && pointer_frozen_for(state, client)) flush_pointer(state)
}

const replay_pointer = (state, client) => {
  const grab = release_replay_pointer(state, client)
  if (grab !== null) deliver_button(state, pointer_window(state), grab.code, true)
  if (pointer_frozen_for(state, client)) flush_pointer(state)
}

const replay_keyboard = (state, client) => {
  const grab = release_replay_keyboard(state, client)
  if (grab === null) return
  deliver_key(state, grab.code, true)
}

const flush_pointer = (state) => {
  for (const event of thaw_pointer(state)) {
    if (event.kind === 'button') apply_button(state, event.number, event.pressed)
    else apply_motion(state, event.x, event.y)
  }
}

export const button = (state, number, pressed) => {
  if (pointer_frozen(state)) return queue_pointer_event(state, { kind: 'button', number, pressed })
  apply_button(state, number, pressed)
}

const apply_button = (state, number, pressed) => {
  const bit = 1 << (number - 1)
  state.input.pointer.buttons = pressed ? state.input.pointer.buttons | bit : state.input.pointer.buttons & ~bit
  route_button(state, pointer_window(state), number, pressed)
  xi_notify(state, { type: 'button', pressed, button: number, deviceid: 2 })
  wayland_seat(state)?.button(number, pressed)
}

const FOCUS_WINDOW = (state) => {
  const focus = state.input.keyboard.focus
  if (focus === FOCUS.PointerRoot) return pointer_window(state)
  if (focus === FOCUS.None) return null
  return state.resources.get(focus) ?? null
}

const LOCK_BITS = new Map([[66, 0x02], [77, 0x10], [78, 0x80]])

const key_state_bit = (keycode) => {
  if (keycode === 50 || keycode === 62) return 'shift'
  if (keycode === 37 || keycode === 105) return 'control'
  if (keycode === 64 || keycode === 108) return 'mod1'
  if (keycode === 133 || keycode === 134) return 'mod4'
  return null
}

const deliver_key = (state, keycode, pressed) => {
  const window = FOCUS_WINDOW(state)
  const mask = pressed ? EVENT_MASK.KeyPress : EVENT_MASK.KeyRelease
  deliver_propagating(state, window, mask, (client, target, seq, child) =>
    key_event(pressed ? 2 : 3, seq, { ...pointer_fields(state, target, child), keycode }, client.little))
  xi_notify(state, { type: 'key', pressed, keycode, deviceid: 3 })
}

const toggle_lock = (keyboard, keycode, pressed) => {
  const bit = LOCK_BITS.get(keycode)
  if (bit === undefined || !pressed) return
  keyboard.lockedMods = (keyboard.lockedMods ^ bit) & 0xff
  if (bit === 0x02) keyboard.lock = (keyboard.lockedMods & bit) !== 0
}

const toggle = (keyboard, keycode, pressed) => {
  if (LOCK_BITS.has(keycode)) return toggle_lock(keyboard, keycode, pressed)
  const bit = key_state_bit(keycode)
  if (bit === null) return
  keyboard[bit] = pressed
}

const changed_mask = (before, after) =>
  (before.effective !== after.effective ? XKB_STATE.ModifierState : 0) |
  (before.base !== after.base ? XKB_STATE.ModifierBase : 0) |
  (before.latched !== after.latched ? XKB_STATE.ModifierLatch : 0) |
  (before.locked !== after.locked ? XKB_STATE.ModifierLock : 0)

const apply_modifier = (state, keycode, pressed) => {
  const before = keyboard_mods(state)
  toggle(state.input.keyboard, keycode, pressed)
  const after = keyboard_mods(state)
  const changed = changed_mask(before, after)
  if (changed !== 0 && typeof state.xkbNotifyState === 'function') state.xkbNotifyState(state, changed, keycode)
  if (changed !== 0) wayland_modifiers(state)
}

const active_key_wins = (state, keycode, pressed) => {
  const grab = active_keyboard(state)
  if (grab === null) return false
  const focus = FOCUS_WINDOW(state)
  if (grab.ownerEvents && focus !== null && focus.owner === grab.client.id) return false
  grabbed_key(state, grab, keycode, pressed, state_mask(state))
  xi_notify(state, { type: 'key', pressed, keycode, deviceid: 3 })
  return true
}

export const key = (state, keycode, pressed) => {
  const keyboard = state.input.keyboard
  keyboard.keycode = keycode
  const modifier = is_modifier(keycode)
  if (modifier) apply_modifier(state, keycode, pressed)
  if (pressed) {
    state.input.keysDown.add(keycode)
    if (!modifier && keyboard.repeatEnabled) state.input.repeatTimers.set(keycode, Date.now() + keyboard.repeatDelay)
  } else {
    state.input.keysDown.delete(keycode)
    state.input.repeatTimers.delete(keycode)
  }
  wayland_seat(state)?.key(keycode, pressed)
  if (active_key_wins(state, keycode, pressed)) return
  const claimed = claim_key(state, {
    code: keycode,
    pressed,
    modifiers: keyboard_mods(state).effective,
    focus: FOCUS_WINDOW(state) ?? pointer_window(state),
    stateMask: state_mask(state),
  })
  if (!claimed) deliver_key(state, keycode, pressed)
}

export const repeat_key = (state, keycode) => {
  if (!active_key_wins(state, keycode, true)) deliver_key(state, keycode, true)
  if (!active_key_wins(state, keycode, false)) deliver_key(state, keycode, false)
}

export const set_repeat = (state, delay, interval) => {
  const keyboard = state.input.keyboard
  if (Number.isInteger(delay) && delay > 0) keyboard.repeatDelay = delay
  if (Number.isInteger(interval) && interval > 0) {
    keyboard.repeatInterval = interval
    keyboard.repeatRate = Math.max(1, Math.round(1000 / interval))
  }
}

export const set_leds = (state, mask) => {
  state.input.keyboard.leds = mask & 0xffff
}

export const set_focus = (state, focus, revertTo = 0) => {
  state.input.keyboard.focus = focus
  state.input.keyboard.revertTo = revertTo
  wayland_focus(state, FOCUS_WINDOW(state))
}

export const warp = (state, x, y) => {
  const point = to_physical(state, x, y)
  state.input.pointer.x = clamp(point.x, 0, state.screen.width - 1)
  state.input.pointer.y = clamp(point.y, 0, state.screen.height - 1)
  sync_pointer_cursor(state)
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
