// input/allow — AllowEvents/thaw/replay per master queue.

import { ALLOW } from 'rt:x11/server/protocol/opcodes.js'
import {
  keyboard_frozen_for,
  pointer_frozen_for,
  replay_keyboard as take_replay_keyboard,
  replay_pointer as take_replay_pointer,
  thaw_keyboard,
  thaw_pointer,
} from 'rt:x11/server/grabs.js'
import { XINPUT_ALLOW } from 'rt:x11/server/protocol/xinput.js'
import { deliver_key, dispatch_key } from './keyboard.js'
import { apply_button, apply_motion, deliver_button, pointer_device, pointer_window } from './pointer.js'
import { bind_state_aliases } from './state.js'

const THAW_POINTER = new Set([ALLOW.AsyncPointer, ALLOW.SyncPointer, ALLOW.AsyncBoth, ALLOW.SyncBoth])
const THAW_KEYBOARD = new Set([ALLOW.AsyncKeyboard, ALLOW.SyncKeyboard, ALLOW.AsyncBoth, ALLOW.SyncBoth])

const thaw_pointer_for = (state, client, master = null) => {
  if (pointer_frozen_for(state, client, master)) flush_pointer(state, master)
}

const thaw_keyboard_for = (state, client, master = null) => {
  if (keyboard_frozen_for(state, client, master)) flush_keyboard(state, master)
}

const thaw_device = (state, client, type, master = null) => {
  if (type === 'keyboard') thaw_keyboard_for(state, client, master)
  else thaw_pointer_for(state, client, master)
}

const paired_type = (type) => (type === 'keyboard' ? 'pointer' : 'keyboard')

const replay_device = (state, client, type, master = null) => {
  if (type === 'keyboard') replay_keyboard(state, client, master)
  else replay_pointer(state, client, master)
}

const thaw_both = (state, client, master = null) => {
  thaw_pointer_for(state, client, master)
  thaw_keyboard_for(state, client, master)
}

const allow_xi2_events = (state, client, mode, device, master = null) => {
  const type = typeof device === 'string' ? device : device?.type
  if (mode === XINPUT_ALLOW.AsyncDevice) return thaw_device(state, client, type, master)
  if (mode === XINPUT_ALLOW.SyncDevice) return thaw_both(state, client, master)
  if (mode === XINPUT_ALLOW.ReplayDevice) return replay_device(state, client, type, master)
  if (mode === XINPUT_ALLOW.AsyncPairedDevice) return thaw_device(state, client, paired_type(type), master)
  if (mode === XINPUT_ALLOW.AsyncPair || mode === XINPUT_ALLOW.SyncPair) return thaw_both(state, client, master)
}

export const allow_events = (state, client, mode, device = null, master = null) => {
  bind_state_aliases(state)
  if (device !== null) return allow_xi2_events(state, client, mode, device, master)
  if (mode === ALLOW.ReplayPointer) return replay_pointer(state, client, master)
  if (mode === ALLOW.ReplayKeyboard) return replay_keyboard(state, client, master)
  if (THAW_POINTER.has(mode) && pointer_frozen_for(state, client, master)) flush_pointer(state, master)
  if (THAW_KEYBOARD.has(mode) && keyboard_frozen_for(state, client, master)) flush_keyboard(state, master)
}

const replay_pointer = (state, client, master = null) => {
  const grab = take_replay_pointer(state, client, master)
  if (grab !== null) deliver_button(state, pointer_window(state, master), grab.code, true, pointer_device(state, grab.device, master), master)
  if (pointer_frozen_for(state, client, master)) flush_pointer(state, master)
}

const replay_keyboard = (state, client, master = null) => {
  const grab = take_replay_keyboard(state, client, master)
  if (grab !== null) deliver_key(state, grab.code, true, grab.device, master)
  if (keyboard_frozen_for(state, client, master)) flush_keyboard(state, master)
}

const flush_pointer = (state, master = null) => {
  for (const event of thaw_pointer(state, master)) {
    if (event.kind === 'button') apply_button(state, event.number, event.pressed, event.source, master)
    else apply_motion(state, event.x, event.y, event.dx, event.dy, event.source, master)
  }
}

const flush_keyboard = (state, master = null) => {
  for (const event of thaw_keyboard(state, master)) {
    dispatch_key(state, event.keycode, event.pressed, event.modifiers, event.source, event.synthetic === true, master)
  }
}
