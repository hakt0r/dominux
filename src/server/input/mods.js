// input/mods — modifier state, state masks and Wayland seat modifier/focus
// propagation shared by pointer and keyboard event paths.

import { session_of_state } from 'rt:x11/server/ext/xkb-state.js'
import { bind_state_aliases, is_core_master, keyboard_of, pointer_of, resolve_master } from './state.js'

const wayland_seat = (state) => state.waylandSeat ?? null

export const wayland_modifiers = (state, master = null) => {
  if (!is_core_master(state, master)) return
  const seat = wayland_seat(state)
  if (seat === null) return
  const mods = keyboard_mods(state, master)
  seat.modifiers(mods.base, mods.latched, mods.locked, mods.group)
}

export const wayland_focus = (state, window, master = null) => {
  if (!is_core_master(state, master)) return
  const seat = wayland_seat(state)
  if (seat === null) return
  const before = seat.keyboard_surface()
  seat.focus_window(state, window)
  const after = seat.keyboard_surface()
  if (after !== before && after !== null) wayland_modifiers(state, master)
}

const keyboard_mods_of = (keyboard) => {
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

const snapshot_mods = (snap) => ({
  base: snap.baseMods,
  latched: snap.latchedMods,
  locked: snap.lockedMods,
  effective: snap.mods,
  group: snap.group,
  lockedGroup: snap.lockedGroup,
  baseGroup: snap.baseGroup,
  latchedGroup: snap.latchedGroup,
})

export const keyboard_mods = (state, master = null) => {
  bind_state_aliases(state)
  const pair = master === null || master === undefined ? null : resolve_master(state, master)
  const keyboard = keyboard_of(state, pair) ?? state.input.keyboard
  const session = session_of_state(state, pair)
  if (session?.snapshot !== undefined) return snapshot_mods(session.snapshot())
  return keyboard_mods_of(keyboard)
}

export const keyboard_state = (state, master = null) => {
  const pair = master === null || master === undefined ? null : resolve_master(state, master)
  const mods = keyboard_mods(state, pair)
  const pointer = pointer_of(state, pair) ?? state.input.pointer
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
    ptrBtnState: pointer.buttons,
  }
}

export const state_mask = (state, master = null) => {
  const pair = master === null || master === undefined ? null : resolve_master(state, master)
  const pointer = pointer_of(state, pair) ?? state.input.pointer
  const buttons = pointer.buttons ?? 0
  let mask = 0
  for (let button = 0; button < 5; button++) if (buttons & (1 << button)) mask |= 1 << (8 + button)
  return mask | keyboard_mods(state, pair).effective
}
