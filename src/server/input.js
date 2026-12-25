// input — pointer/keyboard state, hit testing and core input event delivery.

import { ALLOW, EVENT_MASK, FOCUS } from 'rt:x11/server/protocol/opcodes.js'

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
  keyboard_frozen,
  keyboard_frozen_for,
  pointer_frozen,
  pointer_frozen_for,
  pointer_motion_mask,
  pointer_owned_by,
  queue_key_event,
  queue_pointer_event,
  replay_keyboard as release_replay_keyboard,
  replay_pointer as release_replay_pointer,
  thaw_keyboard as release_thaw_keyboard,
  thaw_pointer,
} from 'rt:x11/server/grabs.js'
import { XINPUT_ALLOW } from 'rt:x11/server/protocol/xinput.js'
import { mask_has, selection_matches } from 'rt:x11/server/ext/xinput-wire.js'
import {
  changed_between, ensure_session, is_modifier_key, model_of_state, session_of_state, sync_keyboard_record,
} from 'rt:x11/server/ext/xkb-state.js'
import { sync_pointer_focus as sync_engine_pointer_focus } from 'rt:x11/server/core/pointer-focus.js'
import { set_cursor } from '../backend/cursor.js'
import { apply_cursor } from 'rt:x11/server/core/cursor.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import { input_contains } from 'rt:x11/server/shapes.js'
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
    window: null,
    path: null,
    syncing: false,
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
  nextDeviceId: 6,
  scrollValues: new Map(),
  grabs: create_grabs(),
  devices: [
    { id: 2, name: 'Virtual core pointer', use: 'master', type: 'pointer', attachment: 0, enabled: true, buttons: 5, axes: 2 },
    { id: 3, name: 'Virtual core keyboard', use: 'master', type: 'keyboard', attachment: 0, enabled: true },
    { id: 4, name: 'dominux evdev pointer', use: 'slave', type: 'pointer', attachment: 2, enabled: true, buttons: 5, axes: 2 },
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
    const border = child.borderWidth ?? 0
    const left = child.x + border
    const top = child.y + border
    if (x < left || y < top || x >= left + child.width || y >= top + child.height) continue
    if (!input_contains(child, x - left, y - top)) continue
    return deepest_at(state, child, x - left, y - top) ?? child
  }
  return window
}

const sync_focus = (state, options = {}) => {
  const hook = state.hooks?.input?.sync_pointer_focus
  return typeof hook === 'function' ? hook(state, options) : sync_engine_pointer_focus(state, options)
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
    baseGroup: mods.baseGroup,
    latchedGroup: mods.latchedGroup,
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
  const session = session_of_state(state)
  if (session?.snapshot !== undefined) {
    const snap = session.snapshot()
    return {
      base: snap.baseMods,
      latched: snap.latchedMods,
      locked: snap.lockedMods,
      effective: snap.mods,
      group: snap.group,
      lockedGroup: snap.lockedGroup,
      baseGroup: snap.baseGroup,
      latchedGroup: snap.latchedGroup,
    }
  }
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
    baseGroup: 0,
    latchedGroup: 0,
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
const DEFAULT_POINTER = Object.freeze({ deviceid: 2, sourceid: 4, master: true })
const DEFAULT_KEYBOARD = Object.freeze({ deviceid: 3, sourceid: 5, master: true })
const pointer_device = (source) => source ?? DEFAULT_POINTER
const keyboard_device = (source) => source ?? DEFAULT_KEYBOARD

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

const deliver_propagating = (state, start, mask, build, device = DEFAULT_POINTER) => {
  if (start === undefined || start === null) return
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
  const previous = state.pointerCursor ?? 0
  if (previous === id) {
    state.pointerCursor = id
    return
  }
  state.pointerCursor = id
  if (id === 0) set_cursor(state, 'default')
  else apply_cursor(state, state.resources.get(id) ?? null)
}

const to_logical = (state, x, y) => state.view?.active === true ? state.view.toLogical(x, y) : { x, y }

const to_physical = (state, x, y) => state.view?.active === true ? state.view.toPhysical(x, y) : { x, y }

const confine_bounds = (state) => {
  const grab = active_pointer(state)
  if (grab === null || grab.confineTo === 0) return null
  const window = state.resources.get(grab.confineTo)
  if (window === undefined || window === null || !window.mapped) return null
  const origin = absolute_position(state, window)
  return { left: origin.x, top: origin.y, right: origin.x + window.width - 1, bottom: origin.y + window.height - 1 }
}

const confine_point = (state, x, y) => {
  const bounds = confine_bounds(state)
  if (bounds === null) return { x, y }
  const point = to_logical(state, x, y)
  const bounded = {
    x: clamp(point.x, bounds.left, bounds.right),
    y: clamp(point.y, bounds.top, bounds.bottom),
  }
  if (bounded.x === point.x && bounded.y === point.y) return { x, y }
  return to_physical(state, bounded.x, bounded.y)
}

export const motion = (state, x, y, dx = null, dy = null, source = null) => {
  if (pointer_frozen(state)) return queue_pointer_event(state, { kind: 'motion', x, y, dx, dy, source })
  apply_motion(state, x, y, dx, dy, source)
}

const deliver_motion = (state, window, device) => {
  const grab = active_pointer(state)
  if (grab !== null && !pointer_owned_by(state, grab, window)) {
    grabbed_motion(state, grab, state_mask(state), device)
    return
  }
  deliver_propagating(state, window, pointer_motion_mask(state), (client, target, seq, child) =>
    motion_event(seq, pointer_fields(state, target, child), client.little), device)
}

const apply_motion = (state, x, y, dx = null, dy = null, source = null) => {
  const pointer = state.input.pointer
  const rawDx = dx ?? x - pointer.x
  const rawDy = dy ?? y - pointer.y
  const bounded = confine_point(state, clamp(x, 0, state.screen.width - 1), clamp(y, 0, state.screen.height - 1))
  pointer.x = bounded.x
  pointer.y = bounded.y
  const point = to_logical(state, pointer.x, pointer.y)
  sync_focus(state)
  const window = pointer_window(state)
  const device = pointer_device(source)
  deliver_motion(state, window, device)
  const tracked = state.input.pointer.window == null ? null : state.resources.get(state.input.pointer.window) ?? null
  sync_pointer_cursor(state, tracked ?? window)
  xi_notify(state, {
    type: 'motion', x: point.x, y: point.y, dx: rawDx, dy: rawDy,
    deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
  })
  wayland_pointer(state, window)
}

export const scroll = (state, horizontal, vertical, source = null) => {
  const device = pointer_device(source)
  const values = state.input.scrollValues.get(device.sourceid) ?? { horizontal: 0, vertical: 0 }
  values.horizontal += horizontal
  values.vertical += vertical
  state.input.scrollValues.set(device.sourceid, values)
  const valuators = []
  if (vertical !== 0) valuators.push({ number: 2, value: values.vertical })
  if (horizontal !== 0) valuators.push({ number: 3, value: values.horizontal })
  xi_notify(state, {
    type: 'scroll', horizontal, vertical, valuators,
    deviceid: device.deviceid, sourceid: device.sourceid, master: device.master, time: state.time,
  })
}

const active_button_wins = (state, number, pressed, window, device) => {
  const grab = active_pointer(state)
  if (grab === null) return null
  if (grab.ownerEvents && window !== null && window.owner === grab.client.id) return null
  grabbed_button(state, grab, number, pressed, state_mask(state), device)
  return grab
}

const deliver_button = (state, window, number, pressed, device) => {
  const mask = pressed ? EVENT_MASK.ButtonPress : EVENT_MASK.ButtonRelease
  deliver_propagating(state, window, mask, (client, target, seq, child) =>
    button_event(pressed ? 4 : 5, seq, { ...pointer_fields(state, target, child), keycode: number }, client.little), device)
}

const route_button = (state, window, number, pressed, device) => {
  const active = active_button_wins(state, number, pressed, window, device)
  if (active !== null) return active.source === 'xi2'
  const claimed = claim_button(state, {
    code: number,
    pressed,
    modifiers: keyboard_mods(state).effective,
    focus: window,
    stateMask: state_mask(state),
    device,
  })
  if (claimed) return state.input.grabs.button?.source === 'xi2'
  deliver_button(state, window, number, pressed, device)
  return false
}

const THAW_POINTER = new Set([ALLOW.AsyncPointer, ALLOW.SyncPointer, ALLOW.AsyncBoth, ALLOW.SyncBoth])
const THAW_KEYBOARD = new Set([ALLOW.AsyncKeyboard, ALLOW.SyncKeyboard, ALLOW.AsyncBoth, ALLOW.SyncBoth])

const thaw_pointer_for = (state, client) => {
  if (pointer_frozen_for(state, client)) flush_pointer(state)
}

const thaw_keyboard_for = (state, client) => {
  if (keyboard_frozen_for(state, client)) flush_keyboard(state)
}

const thaw_device = (state, client, type) => {
  if (type === 'keyboard') thaw_keyboard_for(state, client)
  else thaw_pointer_for(state, client)
}

const paired_type = (type) => (type === 'keyboard' ? 'pointer' : 'keyboard')

const replay_device = (state, client, type) => {
  if (type === 'keyboard') replay_keyboard(state, client)
  else replay_pointer(state, client)
}

const allow_xi2_events = (state, client, mode, device) => {
  const type = typeof device === 'string' ? device : device?.type
  if (mode === XINPUT_ALLOW.AsyncDevice) return thaw_device(state, client, type)
  if (mode === XINPUT_ALLOW.SyncDevice) return thaw_both(state, client)
  if (mode === XINPUT_ALLOW.ReplayDevice) return replay_device(state, client, type)
  if (mode === XINPUT_ALLOW.AsyncPairedDevice) return thaw_device(state, client, paired_type(type))
  if (mode === XINPUT_ALLOW.AsyncPair || mode === XINPUT_ALLOW.SyncPair) return thaw_both(state, client)
}

const thaw_both = (state, client) => {
  thaw_pointer_for(state, client)
  thaw_keyboard_for(state, client)
}

export const allow_events = (state, client, mode, device = null) => {
  if (device !== null) return allow_xi2_events(state, client, mode, device)
  if (mode === ALLOW.ReplayPointer) return replay_pointer(state, client)
  if (mode === ALLOW.ReplayKeyboard) return replay_keyboard(state, client)
  if (THAW_POINTER.has(mode) && pointer_frozen_for(state, client)) flush_pointer(state)
  if (THAW_KEYBOARD.has(mode) && keyboard_frozen_for(state, client)) flush_keyboard(state)
}

const replay_pointer = (state, client) => {
  const grab = release_replay_pointer(state, client)
  if (grab !== null) deliver_button(state, pointer_window(state), grab.code, true, pointer_device(grab.device))
  if (pointer_frozen_for(state, client)) flush_pointer(state)
}

const replay_keyboard = (state, client) => {
  const grab = release_replay_keyboard(state, client)
  if (grab !== null) deliver_key(state, grab.code, true, grab.device)
  if (keyboard_frozen_for(state, client)) flush_keyboard(state)
}

const flush_pointer = (state) => {
  for (const event of thaw_pointer(state)) {
    if (event.kind === 'button') apply_button(state, event.number, event.pressed, event.source)
    else apply_motion(state, event.x, event.y, event.dx, event.dy, event.source)
  }
}

const flush_keyboard = (state) => {
  for (const event of release_thaw_keyboard(state)) dispatch_key(state, event.keycode, event.pressed, event.modifiers, event.source)
}

export const button = (state, number, pressed, source = null) => {
  if (pointer_frozen(state)) return queue_pointer_event(state, { kind: 'button', number, pressed, source })
  apply_button(state, number, pressed, source)
}

const mapped_button = (state, number) => {
  const map = state.pointerMap
  if (map === null || map === undefined) return number
  const mapped = map[number - 1]
  return mapped === undefined ? number : mapped
}

const apply_button = (state, number, pressed, source = null) => {
  const mapped = mapped_button(state, number)
  if (mapped === 0) return
  sync_focus(state)
  const bit = 1 << (mapped - 1)
  state.input.pointer.buttons = pressed ? state.input.pointer.buttons | bit : state.input.pointer.buttons & ~bit
  const device = pointer_device(source)
  const skip_xi = route_button(state, pointer_window(state), mapped, pressed, device)
  if (!skip_xi) {
    xi_notify(state, {
      type: 'button', pressed, button: mapped,
      deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
    })
  }
  wayland_seat(state)?.button(mapped, pressed)
}

const FOCUS_WINDOW = (state) => {
  const focus = state.input.keyboard.focus
  if (focus === FOCUS.PointerRoot) return pointer_window(state)
  if (focus === FOCUS.None) return null
  return state.resources.get(focus) ?? null
}



const deliver_key = (state, keycode, pressed, source = null) => {
  const window = FOCUS_WINDOW(state)
  const mask = pressed ? EVENT_MASK.KeyPress : EVENT_MASK.KeyRelease
  const device = keyboard_device(source)
  deliver_propagating(state, window, mask, (client, target, seq, child) =>
    key_event(pressed ? 2 : 3, seq, { ...pointer_fields(state, target, child), keycode }, client.little), device)
  xi_notify(state, {
    type: 'key', pressed, keycode,
    deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
  })
}



const active_key_wins = (state, keycode, pressed, source = null) => {
  const grab = active_keyboard(state)
  if (grab === null) return false
  const focus = FOCUS_WINDOW(state)
  if (grab.ownerEvents && focus !== null && focus.owner === grab.client.id) return false
  const device = keyboard_device(source)
  grabbed_key(state, grab, keycode, pressed, state_mask(state), device)
  if (grab.source !== 'xi2') {
    xi_notify(state, {
      type: 'key', pressed, keycode,
      deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
    })
  }
  return true
}

const dispatch_key = (state, keycode, pressed, modifiers = keyboard_mods(state).effective, source = null) => {
  if (keyboard_frozen(state)) return queue_key_event(state, { keycode, pressed, modifiers, source })
  wayland_seat(state)?.key(keycode, pressed)
  if (active_key_wins(state, keycode, pressed, source)) return
  const claimed = claim_key(state, {
    code: keycode,
    pressed,
    modifiers,
    focus: FOCUS_WINDOW(state) ?? pointer_window(state),
    stateMask: state_mask(state),
    device: keyboard_device(source),
  })
  if (!claimed) deliver_key(state, keycode, pressed, source)
}

const schedule_repeat = (state, keycode) => {
  const keyboard = state.input.keyboard
  state.input.repeatTimers.clear()
  state.input.repeatTimers.set(keycode, Date.now() + keyboard.repeatDelay)
}

export const key = (state, keycode, pressed, source = null) => {
  const keyboard = state.input.keyboard
  keyboard.keycode = keycode
  const model = model_of_state(state)
  const modifier = is_modifier_key(model, keycode)
  const session = ensure_session(state)
  const before = session.snapshot()
  const modifiers = before.mods
  session.update_key(keycode, pressed)
  const after = session.snapshot()
  sync_keyboard_record(state, after)
  const changed = changed_between(before, after)
  if (changed !== 0 && typeof state.xkbNotifyState === 'function') state.xkbNotifyState(state, changed, keycode)
  if (changed !== 0) wayland_modifiers(state)
  if (pressed) {
    state.input.keysDown.add(keycode)
    if (!modifier && keyboard.repeatEnabled) schedule_repeat(state, keycode)
  } else {
    state.input.keysDown.delete(keycode)
    state.input.repeatTimers.delete(keycode)
  }
  dispatch_key(state, keycode, pressed, modifiers, source)
}

export const repeat_key = (state, keycode, now = Date.now()) => {
  state.time = now
  dispatch_key(state, keycode, false)
  dispatch_key(state, keycode, true)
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
  const bounded = confine_point(state, point.x, point.y)
  motion(state, bounded.x, bounded.y)
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
