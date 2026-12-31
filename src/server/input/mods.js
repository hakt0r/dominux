import { session_of_state } from 'rt:x11/server/ext/xkb-state.js'
import { bind_state_aliases, is_core_master, keyboard_of, pointer_of, resolve_master } from './state.js'
export const wayland_seat = (state) => state.waylandSeat ?? null
const pair_of = (state, master) => (master == null ? null : resolve_master(state, master))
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
  const base = (keyboard.shift ? 1 : 0) | (keyboard.control ? 4 : 0) |
    (keyboard.mod1 ? 8 : 0) | (keyboard.mod2 ? 16 : 0) | (keyboard.mod3 ? 32 : 0) |
    (keyboard.mod4 ? 64 : 0) | (keyboard.mod5 ? 128 : 0)
  const latched = keyboard.latchedMods & 0xff, locked = keyboard.lockedMods & 0xff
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
  const pair = pair_of(state, master), keyboard = keyboard_of(state, pair) ?? state.input.keyboard
  const session = session_of_state(state, pair)
  return session?.snapshot !== undefined ? snapshot_mods(session.snapshot()) : keyboard_mods_of(keyboard)
}
export const keyboard_state = (state, master = null) => {
  const pair = pair_of(state, master)
  const mods = keyboard_mods(state, pair), pointer = pointer_of(state, pair) ?? state.input.pointer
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
  const pair = pair_of(state, master)
  const pointer = pointer_of(state, pair) ?? state.input.pointer, buttons = pointer.buttons ?? 0
  let mask = 0
  for (let button = 1; button <= 5; button++) if (buttons & (1 << button)) mask |= 1 << (7 + button)
  return mask | keyboard_mods(state, pair).effective
}
