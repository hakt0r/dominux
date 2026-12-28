// input/keyboard — per-master key routing, focus, autorepeat and XKB record
// synchronisation.

import { EVENT_MASK, FOCUS } from 'rt:x11/server/protocol/opcodes.js'
import { key_event } from 'rt:x11/server/protocol/events.js'
import {
  active_keyboard,
  claim_key,
  grabbed_key,
  keyboard_frozen,
  queue_key_event,
} from 'rt:x11/server/grabs.js'
import {
  changed_between,
  ensure_session,
  is_modifier_key,
  model_of_state,
  sync_keyboard_record,
  write_keyboard_snapshot,
} from 'rt:x11/server/ext/xkb-state.js'
import { keyboard_mods, keyboard_state, state_mask, wayland_focus, wayland_modifiers } from './mods.js'
import { deliver_propagating, keyboard_device, pointer_fields, pointer_window, xi_notify } from './pointer.js'
import { bind_state_aliases, event_master, is_core_master, keyboard_of } from './state.js'

export { keyboard_mods, keyboard_state, state_mask } from './mods.js'

const noop = () => {}

export const keyboard_control = (state) =>
  state.keyboardControl ?? (state.keyboardControl = {
    keyClickPercent: 50,
    bellPercent: 50,
    bellPitch: 400,
    bellDuration: 100,
    ledMode: 0,
  })

const FOCUS_WINDOW = (state, master = null) => {
  const focus = (keyboard_of(state, master) ?? state.input.keyboard).focus
  if (focus === FOCUS.PointerRoot) return pointer_window(state, master)
  if (focus === FOCUS.None) return null
  return state.resources.get(focus) ?? null
}

export const deliver_key = (state, keycode, pressed, source = null, master = null) => {
  const pair = event_master(state, source, master)
  if (pair === null) return
  const window = FOCUS_WINDOW(state, pair)
  const mask = pressed ? EVENT_MASK.KeyPress : EVENT_MASK.KeyRelease
  const device = keyboard_device(state, source, pair)
  deliver_propagating(state, window, mask, (client, target, seq, child) =>
    key_event(pressed ? 2 : 3, seq, { ...pointer_fields(state, target, child, pair), keycode }, client.little), device)
  xi_notify(state, {
    type: 'key', pressed, keycode,
    deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
  })
}

const active_key_wins = (state, keycode, pressed, source = null, master = null) => {
  const pair = event_master(state, source, master)
  if (pair === null) return true
  const grab = active_keyboard(state, pair)
  if (grab === null) return false
  const focus = FOCUS_WINDOW(state, pair)
  if (grab.ownerEvents && focus !== null && focus.owner === grab.client.id) return false
  const device = keyboard_device(state, source, pair)
  grabbed_key(state, grab, keycode, pressed, state_mask(state, pair), device, pair)
  if (grab.source !== 'xi2') {
    xi_notify(state, {
      type: 'key', pressed, keycode,
      deviceid: device.deviceid, sourceid: device.sourceid, master: device.master,
    })
  }
  return true
}

export const dispatch_key = (
  state, keycode, pressed, modifiers = undefined, source = null, synthetic = false, master = null,
) => {
  const pair = event_master(state, source, master)
  if (pair === null) return
  const effective = modifiers === undefined ? keyboard_mods(state, pair).effective : modifiers
  if (keyboard_frozen(state, pair)) return queue_key_event(state, { keycode, pressed, modifiers: effective, source, synthetic }, pair)
  if (is_core_master(state, pair)) state.waylandSeat?.key(keycode, pressed, synthetic)
  if (active_key_wins(state, keycode, pressed, source, pair)) return
  const claimed = claim_key(state, {
    code: keycode,
    pressed,
    modifiers: effective,
    focus: FOCUS_WINDOW(state, pair) ?? pointer_window(state, pair),
    stateMask: state_mask(state, pair),
    device: keyboard_device(state, source, pair),
  }, pair)
  if (!claimed) deliver_key(state, keycode, pressed, source, pair)
}

const schedule_repeat = (state, keycode, master = null) => {
  const keyboard = keyboard_of(state, master) ?? state.input.keyboard
  keyboard.repeatTimers.clear()
  keyboard.repeatTimers.set(keycode, Date.now() + keyboard.repeatDelay)
}

export const key = (state, keycode, pressed, source = null, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, source, master)
  if (pair === null) return
  const keyboard = keyboard_of(state, pair) ?? state.input.keyboard
  const is_core = is_core_master(state, pair)
  keyboard.keycode = keycode
  const model = model_of_state(state)
  const modifier = is_modifier_key(model, keycode)
  const session = ensure_session(state, pair)
  const before = session.snapshot()
  const modifiers = before.mods
  session.update_key(keycode, pressed)
  const after = session.snapshot()
  if (is_core) sync_keyboard_record(state, after)
  else write_keyboard_snapshot(keyboard, after)
  const changed = changed_between(before, after)
  if (changed !== 0 && typeof state.xkbNotifyState === 'function') state.xkbNotifyState(state, changed, keycode, pair)
  if (changed !== 0 && is_core) wayland_modifiers(state, pair)
  if (pressed) {
    keyboard.keysDown.add(keycode)
    if (!modifier && keyboard.repeatEnabled) schedule_repeat(state, keycode, pair)
  } else {
    keyboard.keysDown.delete(keycode)
    keyboard.repeatTimers.delete(keycode)
  }
  dispatch_key(state, keycode, pressed, modifiers, source, false, pair)
}

export const repeat_key = (state, keycode, now = Date.now(), master = null) => {
  const pair = event_master(state, null, master)
  state.time = now
  dispatch_key(state, keycode, false, undefined, null, true, pair)
  dispatch_key(state, keycode, true, undefined, null, true, pair)
}

export const set_repeat = (state, delay, interval, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, null, master)
  const keyboard = keyboard_of(state, pair) ?? state.input.keyboard
  if (Number.isInteger(delay) && delay > 0) keyboard.repeatDelay = delay
  if (Number.isInteger(interval) && interval > 0) {
    keyboard.repeatInterval = interval
    keyboard.repeatRate = Math.max(1, Math.round(1000 / interval))
  }
  if (is_core_master(state, pair) && typeof state.waylandRepeatInfo === 'function') {
    Promise.resolve(state.waylandRepeatInfo(keyboard.repeatDelay, keyboard.repeatInterval)).catch(noop)
  }
}

export const set_leds = (state, mask, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, null, master)
  const keyboard = keyboard_of(state, pair) ?? state.input.keyboard
  keyboard.leds = mask & 0xffff
}

export const set_focus = (state, focus, revertTo = 0, master = null) => {
  bind_state_aliases(state)
  const pair = event_master(state, null, master)
  const keyboard = keyboard_of(state, pair) ?? state.input.keyboard
  keyboard.focus = focus
  keyboard.revertTo = revertTo
  if (is_core_master(state, pair)) wayland_focus(state, FOCUS_WINDOW(state, pair), pair)
}
