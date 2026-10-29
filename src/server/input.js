// input — pointer/keyboard state, hit testing and core input event delivery.

import { EVENT_MASK, FOCUS, MAP_STATE } from '../protocol/opcodes.js'
import { button_event, key_event, motion_event } from '../protocol/events.js'
import { client_mask } from './events.js'

export const create_input = (screen) => ({
  pointer: {
    x: Math.floor(screen.width / 2),
    y: Math.floor(screen.height / 2),
    buttons: 0,
    child: 0,
  },
  keyboard: { focus: FOCUS.PointerRoot, revertTo: 0, keycode: 0 },
  devices: [
    { id: 2, name: 'Virtual core pointer', use: 'master', type: 'pointer', attachment: 0, enabled: true },
    { id: 3, name: 'Virtual core keyboard', use: 'master', type: 'keyboard', attachment: 0, enabled: true },
    { id: 4, name: 'dominux evdev pointer', use: 'slave', type: 'pointer', attachment: 2, enabled: true },
    { id: 5, name: 'dominux evdev keyboard', use: 'slave', type: 'keyboard', attachment: 3, enabled: true },
  ],
})

export const device_by_id = (state, id) => state.input.devices.find((device) => device.id === id) ?? null

export const pointer_window = (state) => {
  const root = state.resources.get(state.screen.root)
  const { x, y } = state.input.pointer
  return deepest_at(state, root, x, y) ?? root
}

const deepest_at = (state, window, x, y) => {
  for (let i = window.children.length - 1; i >= 0; i--) {
    const child = state.resources.get(window.children[i])
    if (child === undefined || !child.mapped || child.class === 2) continue
    const left = child.x
    const top = child.y
    if (x < left || y < top || x >= left + child.width || y >= top + child.height) continue
    return deepest_at(state, child, x - left, y - top) ?? child
  }
  return window
}

export const state_mask = (state) => {
  const buttons = state.input.pointer.buttons
  let mask = 0
  for (let button = 0; button < 5; button++) if (buttons & (1 << button)) mask |= 1 << (8 + button)
  if (state.input.keyboard.shift) mask |= 1 << 0
  if (state.input.keyboard.lock) mask |= 1 << 1
  if (state.input.keyboard.control) mask |= 1 << 2
  if (state.input.keyboard.mod1) mask |= 1 << 3
  if (state.input.keyboard.mod4) mask |= 1 << 6
  return mask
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

const deliver_propagating = (state, start, mask, build) => {
  if (start === undefined || start === null) return
  const chain = ancestors(state, start)
  for (const client of state.clients) {
    if (client.closed) continue
    for (const window of chain) {
      const selected = client_mask(window, client)
      if ((selected & mask) !== 0) {
        client.out.push(build(client, window, client.sequence & 0xffff))
        break
      }
      if ((window.attributes.dontPropagate & mask) !== 0) break
    }
  }
}

const pointer_fields = (state, eventWindow) => {
  const { x, y } = state.input.pointer
  const root = state.resources.get(state.screen.root)
  return {
    time: state.time,
    root: root.id,
    event: eventWindow.id,
    child: 0,
    rootX: x,
    rootY: y,
    eventX: x,
    eventY: y,
    state: state_mask(state),
    sameScreen: true,
  }
}

export const motion = (state, x, y) => {
  state.input.pointer.x = clamp(x, 0, state.screen.width - 1)
  state.input.pointer.y = clamp(y, 0, state.screen.height - 1)
  const window = pointer_window(state)
  deliver_propagating(state, window, EVENT_MASK.PointerMotion | EVENT_MASK.ButtonMotion, (client, target, seq) =>
    motion_event(seq, pointer_fields(state, target), client.little))
}

export const button = (state, number, pressed) => {
  const bit = 1 << (number - 1)
  state.input.pointer.buttons = pressed ? state.input.pointer.buttons | bit : state.input.pointer.buttons & ~bit
  const window = pointer_window(state)
  const mask = pressed ? EVENT_MASK.ButtonPress : EVENT_MASK.ButtonRelease
  deliver_propagating(state, window, mask, (client, target, seq) =>
    button_event(pressed ? 4 : 5, seq, { ...pointer_fields(state, target), keycode: number }, client.little))
}

const FOCUS_WINDOW = (state) => {
  const focus = state.input.keyboard.focus
  if (focus === FOCUS.PointerRoot) return pointer_window(state)
  if (focus === FOCUS.None) return null
  return state.resources.get(focus) ?? null
}

const key_state_bit = (keycode) => {
  if (keycode === 50 || keycode === 62) return 'shift'
  if (keycode === 66) return 'lock'
  if (keycode === 37 || keycode === 105) return 'control'
  if (keycode === 64 || keycode === 108) return 'mod1'
  if (keycode === 133 || keycode === 134) return 'mod4'
  return null
}

export const key = (state, keycode, pressed) => {
  state.input.keyboard.keycode = keycode
  const bit = key_state_bit(keycode)
  if (bit !== null) state.input.keyboard[bit] = pressed
  const window = FOCUS_WINDOW(state)
  const mask = pressed ? EVENT_MASK.KeyPress : EVENT_MASK.KeyRelease
  deliver_propagating(state, window, mask, (client, target, seq) =>
    key_event(pressed ? 2 : 3, seq, { ...pointer_fields(state, target), keycode }, client.little))
}

export const set_focus = (state, focus, revertTo = 0) => {
  state.input.keyboard.focus = focus
  state.input.keyboard.revertTo = revertTo
}

export const warp = (state, x, y) => {
  state.input.pointer.x = clamp(x, 0, state.screen.width - 1)
  state.input.pointer.y = clamp(y, 0, state.screen.height - 1)
}

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
