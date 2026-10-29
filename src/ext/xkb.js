// XKEYBOARD 1.0 — state, controls, a complete map, names and notifications.

import { XKB, XKB_EVENT, XKB_EVENT_MASK, XKB_MAP_COMPONENT, XKB_STATE } from '../protocol/xkb.js'
import { writer } from '../protocol/writer.js'
import {
  KEY_TYPES, KEY_TYPE_INDEX, MODIFIER_NAMES, MODIFIER_MASKS,
  xkb_type_for, keycode_range, symbols_for, modifier_map,
} from '../server/keymap.js'
import { keyboard_state, set_repeat } from '../server/input.js'
import { change_property } from '../server/properties.js'

const DEVICE_ID = 3
const KEYCODE_FIRST = keycode_range().first
const KEYCODE_LAST = keycode_range().last
const KEYCODE_COUNT = keycode_range().count

const PRESENT = XKB_MAP_COMPONENT.KeyTypes | XKB_MAP_COMPONENT.KeySyms | XKB_MAP_COMPONENT.ModifierMap |
  XKB_MAP_COMPONENT.ExplicitComponents | XKB_MAP_COMPONENT.VirtualMods | XKB_MAP_COMPONENT.VirtualModMap

const TYPE_MAP_ENTRIES = Object.freeze({
  ONE_LEVEL: [],
  TWO_LEVEL: [[0x01, 1, 0x01]],
  ALPHABETIC: [[0x01, 1, 0x01], [0x02, 1, 0x02]],
  KEYPAD: [[0x01, 1, 0x01], [0x10, 1, 0x10]],
  FOUR_LEVEL: [[0x01, 1, 0x01], [0x80, 2, 0x80], [0x81, 3, 0x81]],
})

const VIRTUAL_MODS = Object.freeze([
  Object.freeze({ mask: 0x01, real: 0x10 }),
  Object.freeze({ mask: 0x02, real: 0x08 }),
  Object.freeze({ mask: 0x04, real: 0x80 }),
])
const VIRTUAL_MODS_MASK = 0x07

const RULES = 'evdev'
const MODEL = 'pc105'
const LAYOUT = 'us'
const VARIANT = ''
const OPTIONS = ''
const RULES_NAMES = Object.freeze([RULES, MODEL, LAYOUT, VARIANT, OPTIONS])
const NAMES = Object.freeze({ keycodes: RULES, geometry: MODEL, symbols: LAYOUT, physSymbols: LAYOUT, types: 'complete', compat: 'complete' })
const NAMES_MASK = 0x3f
const NAMES_ORDER = ['keycodes', 'geometry', 'symbols', 'physSymbols', 'types', 'compat']

const REPEAT_MASK = 0x01
const ENABLED_CONTROLS = 0x201

const patch8 = (w, offset, value) => {
  const next = w.at(offset + 1)
  w.patch_u16(offset, w.little ? (value & 0xff) | (next << 8) : ((value & 0xff) << 8) | next)
}

export const extension = {
  name: 'XKEYBOARD',
  handle(ctx) {
    install_hooks(ctx.state)
    try {
      return route(ctx)
    } catch {
      return ctx.bad()
    }
  },
}

const route = (ctx) => {
  const request = ctx.req.r
  switch (ctx.req.data) {
    case XKB.UseExtension: return use_extension(ctx, request)
    case XKB.SelectEvents: return select_events(ctx, request)
    case XKB.Bell: return bell(ctx, request)
    case XKB.GetState: return get_state(ctx)
    case XKB.LatchLockState: return latch_lock_state(ctx, request)
    case XKB.GetControls: return get_controls(ctx)
    case XKB.SetControls: return set_controls(ctx, request)
    case XKB.GetMap: return get_map(ctx, request)
    case XKB.GetNames: return get_names(ctx, request)
    case XKB.PerClientFlags: return per_client_flags(ctx, request)
    case XKB.GetDeviceInfo: return get_device_info(ctx, request)
    default: return ctx.bad()
  }
}

const use_extension = (ctx, request) => {
  request.rest()
  ensure_rules(ctx)
  const [major, minor] = ctx.extension.version
  return ctx.reply(1, (w) => { w.u32(major); w.u32(minor) })
}

const ensure_rules = (ctx) => {
  if (ctx.state.rulesNamesSet === true) return
  const root = ctx.state.resources.get(ctx.state.screen.root)
  if (root === undefined) return
  const atom = ctx.atom('_XKB_RULES_NAMES')
  const type = ctx.atom('STRING')
  const data = new TextEncoder().encode(RULES_NAMES.join('\0'))
  change_property(ctx.state, root, atom, type, 8, data, 0)
  ctx.state.rulesNamesSet = true
}

const selections = (state) => state.xkbSelections ?? (state.xkbSelections = new Map())

const client_selection = (state, client) => {
  const table = selections(state)
  const current = table.get(client.id) ?? { events: 0, map: 0 }
  table.set(client.id, current)
  return current
}

const select_events = (ctx, request) => {
  request.u16()
  request.u16()
  const clear = request.u16()
  const selectAll = request.u16()
  const affectMap = request.u16()
  const map = request.u16()
  request.rest()
  const selection = client_selection(ctx.state, ctx.client)
  selection.events = ((selection.events & ~clear) | selectAll) & 0xfff
  selection.map = ((selection.map & ~affectMap) | (map & affectMap)) & 0xff
  if (selection.map !== 0) emit_map_notify(ctx.state)
  return null
}

const bell = (ctx, request) => {
  request.rest()
  return null
}

const get_state = (ctx) => {
  const state = keyboard_state(ctx.state)
  return ctx.reply(DEVICE_ID, (w) => {
    w.length = 8
    w.u8(state.mods).u8(state.baseMods).u8(state.latchedMods).u8(state.lockedMods)
    w.u8(state.group).u8(state.lockedGroup).i16(state.baseGroup).i16(state.latchedGroup)
    w.u8(state.compatState).u8(state.grabMods).u8(state.compatGrabMods)
    w.u8(state.lookupMods).u8(state.compatLookupMods)
    w.u8(0).u16(state.ptrBtnState).u16(0).u32(0)
  })
}

const get_controls = (ctx) => {
  const keyboard = ctx.state.input.keyboard
  return ctx.reply(DEVICE_ID, (w) => {
    patch8(w, 8, 1); patch8(w, 9, 4); patch8(w, 10, 0); patch8(w, 11, 0)
    patch8(w, 12, 0); patch8(w, 13, 0); patch8(w, 14, 0); patch8(w, 15, 0)
    w.patch_u16(16, 0); w.patch_u16(18, 0)
    w.patch_u16(20, keyboard.repeatDelay); w.patch_u16(22, keyboard.repeatInterval)
    w.patch_u16(24, 0); w.patch_u16(26, 0); w.patch_u16(28, 0); w.patch_u16(30, 0)
    w.u16(0).u16(0).i16(0)
    w.u16(0).u16(0).u16(0).u16(0).u16(0)
    w.u32(0).u32(0).u32(keyboard.repeatEnabled ? ENABLED_CONTROLS : ENABLED_CONTROLS & ~REPEAT_MASK)
    w.bytes(per_key_repeat(keyboard.repeatEnabled))
  })
}

const per_key_repeat = (enabled) => {
  const bytes = new Uint8Array(32)
  if (enabled) bytes.fill(0xff)
  return bytes
}

const latch_lock_state = (ctx, request) => {
  const keyboard = ctx.state.input.keyboard
  request.u16()
  const affectLocks = request.u8()
  const modLocks = request.u8()
  const lockGroup = request.u8()
  const groupLock = request.u8()
  const affectLatches = request.u8()
  const modLatches = request.u8()
  request.u8()
  const latchGroup = request.u8()
  const groupLatch = request.i16()
  if (affectLocks !== 0) keyboard.lockedMods = modLocks & 0xff
  if (affectLatches !== 0) keyboard.latchedMods = modLatches & 0xff
  if (lockGroup !== 0) keyboard.lockedGroup = groupLock & 0xff
  if (latchGroup !== 0) keyboard.group = groupLatch & 0xff
  emit_state_notify(ctx.state, XKB_STATE.ModifierState | XKB_STATE.ModifierLatch | XKB_STATE.ModifierLock)
  return null
}

const set_controls = (ctx, request) => {
  const keyboard = ctx.state.input.keyboard
  request.u16()
  request.u8().u8().u8().u8()
  request.u16().u16().u16().u16()
  request.u8().u8().u16().u16()
  request.u32()
  const enabled = request.u32()
  const change = request.u32()
  const delay = request.u16()
  const interval = request.u16()
  if ((change & REPEAT_MASK) !== 0) keyboard.repeatEnabled = (enabled & REPEAT_MASK) !== 0
  set_repeat(ctx.state, delay, interval)
  emit_controls_notify(ctx.state, change)
  return null
}

const get_map = (ctx, request) => {
  request.u16()
  request.u16()
  request.rest()
  const modmap_keys = modifier_keycodes(ctx.state)
  const vmodmap_keys = virtual_mod_map()
  const syms = key_syms_map(ctx.state)
  return ctx.reply(DEVICE_ID, (w) => {
    write_map_header(w, {
      present: PRESENT,
      firstType: 0,
      nTypes: KEY_TYPES.length,
      firstKeySym: KEYCODE_FIRST,
      totalSyms: syms.total,
      nKeySyms: KEYCODE_COUNT,
      firstKeyExplicit: KEYCODE_FIRST,
      nKeyExplicit: KEYCODE_COUNT,
      firstModMapKey: modmap_keys[0]?.[0] ?? 0,
      nModMapKeys: modmap_keys.length,
      firstVModMapKey: vmodmap_keys[0]?.[0] ?? 0,
      nVModMapKeys: vmodmap_keys.length,
      virtualMods: VIRTUAL_MODS_MASK,
    })
    write_types(w)
    write_syms(w, syms)
    write_virtual_mods(w)
    write_explicit(w)
    write_modmap(w, modmap_keys)
    write_vmodmap(w, vmodmap_keys)
  })
}

const write_map_header = (w, map) => {
  w.length = 40
  w.patch_u16(8, 0); patch8(w, 10, KEYCODE_FIRST); patch8(w, 11, KEYCODE_LAST)
  w.patch_u16(12, map.present); patch8(w, 14, map.firstType); patch8(w, 15, map.nTypes)
  patch8(w, 16, map.nTypes); patch8(w, 17, map.firstKeySym)
  w.patch_u16(18, map.totalSyms); patch8(w, 20, map.nKeySyms); patch8(w, 21, KEYCODE_FIRST)
  w.patch_u16(22, 0); patch8(w, 24, 0); patch8(w, 25, KEYCODE_FIRST)
  patch8(w, 26, 0); patch8(w, 27, 0)
  patch8(w, 28, map.firstKeyExplicit); patch8(w, 29, map.nKeyExplicit); patch8(w, 30, map.nKeyExplicit)
  patch8(w, 31, map.firstModMapKey); patch8(w, 32, map.nModMapKeys); patch8(w, 33, map.nModMapKeys)
  patch8(w, 34, map.firstVModMapKey); patch8(w, 35, map.nVModMapKeys); patch8(w, 36, map.nVModMapKeys)
  patch8(w, 37, 0); w.patch_u16(38, map.virtualMods)
}

const write_types = (w) => {
  for (const type of KEY_TYPES) {
    const entries = TYPE_MAP_ENTRIES[type.name]
    w.u8(type.mask).u8(type.mods).u16(0)
    w.u8(type.levels).u8(entries.length).u8(0).u8(0)
    for (const [mask, level, mods] of entries) w.u8(1).u8(mask).u8(level).u8(mods).u16(0).u16(0)
  }
}

const key_syms_map = (state) => {
  const codes = []
  let total = 0
  for (let code = KEYCODE_FIRST; code <= KEYCODE_LAST; code++) {
    const type = xkb_type_for(code, state.keymap)
    const levels = KEY_TYPES[KEY_TYPE_INDEX[type]].levels
    codes.push({ code, index: KEY_TYPE_INDEX[type], levels })
    total += levels
  }
  return { codes, total, overrides: state.keymap }
}

const write_syms = (w, syms) => {
  for (const entry of syms.codes) {
    w.u8(entry.index).u8(0).u8(0).u8(0)
    w.u8(0).u8(entry.levels).u16(entry.levels)
  }
  for (const entry of syms.codes) {
    const values = symbols_for(entry.code, syms.overrides)
    for (let level = 0; level < entry.levels; level++) w.u32(values[level] ?? 0)
  }
}

const write_virtual_mods = (w) => {
  for (const mod of VIRTUAL_MODS) w.u8(mod.real)
  w.align()
}

const write_explicit = (w) => {
  for (let code = KEYCODE_FIRST; code <= KEYCODE_LAST; code++) w.u8(code).u8(0)
}

const modifier_keycodes = (state) => {
  const map = modifier_map(state.modifierMap)
  const entries = []
  for (const name of MODIFIER_NAMES) {
    for (const code of map[name]) entries.push([code, MODIFIER_MASKS[name]])
  }
  return entries.sort((left, right) => left[0] - right[0])
}

const virtual_mod_map = () => {
  const entries = [[64, 0x02], [77, 0x01], [78, 0x04], [108, 0x02]]
  return entries.sort((left, right) => left[0] - right[0])
}

const write_modmap = (w, entries) => {
  for (const [code, mask] of entries) w.u8(code).u8(mask)
  w.align()
}

const write_vmodmap = (w, entries) => {
  for (const [code, vmods] of entries) w.u8(code).u8(0).u16(vmods)
}

const get_names = (ctx, request) => {
  request.u16()
  request.u16()
  request.u32()
  request.rest()
  ensure_rules(ctx)
  return ctx.reply(DEVICE_ID, (w) => {
    w.patch_u32(8, NAMES_MASK)
    patch8(w, 12, KEYCODE_FIRST)
    patch8(w, 13, KEYCODE_LAST)
    patch8(w, 14, KEY_TYPES.length)
    patch8(w, 15, 0)
    w.patch_u16(16, VIRTUAL_MODS_MASK)
    patch8(w, 18, KEYCODE_FIRST)
    patch8(w, 19, 0)
    w.patch_u32(20, 0)
    patch8(w, 24, 0)
    patch8(w, 25, 0)
    w.patch_u16(26, 0)
    w.patch_u32(28, 0)
    for (const name of NAMES_ORDER) w.u8(NAMES[name].length).string8(NAMES[name]).align()
  })
}

const per_client_flags = (ctx, request) => {
  request.rest()
  return ctx.reply(DEVICE_ID, (w) => w.u32(0).u32(0).u32(0).u32(0))
}

const get_device_info = (ctx, request) => {
  request.rest()
  return ctx.reply(DEVICE_ID, (w) => {
    w.u16(0x3).u16(0x3).u16(1).u16(1)
    w.u8(1).u8(0).u8(0).u8(0)
    w.u16(0).u16(0).u16(0).u16(0)
  })
}

const install_hooks = (state) => {
  state.xkbNotifyState = (target, changed, keycode) => emit_state_notify(target, changed, keycode)
}

const emit_to = (state, bit, build) => {
  const entry = state.byName?.get('XKEYBOARD')
  if (entry === undefined) return
  for (const client of state.clients) {
    if (client.closed) continue
    const selection = state.xkbSelections?.get(client.id)
    if (selection === undefined || (selection.events & bit) === 0) continue
    client.out.push(build(client, entry.firstEvent))
  }
}

const emit_state_notify = (state, changed = XKB_STATE.ModifierState, keycode = 0) => {
  emit_to(state, XKB_EVENT_MASK.StateNotify, (client, firstEvent) => {
    const current = keyboard_state(state)
    const w = writer({ little: client.little, size: 32 })
    w.u8(firstEvent + XKB_EVENT.StateNotify).u8(XKB_EVENT.StateNotify).u16(client.sequence & 0xffff)
    w.u32(state.time).u8(DEVICE_ID)
    w.u8(current.mods).u8(current.baseMods).u8(current.latchedMods).u8(current.lockedMods)
    w.u8(current.group).i16(current.baseGroup).i16(current.latchedGroup).u8(current.lockedGroup)
    w.u8(current.compatState).u8(current.grabMods).u8(current.compatGrabMods)
    w.u8(current.lookupMods).u8(current.compatLookupMods)
    w.u16(current.ptrBtnState).u16(changed & 0xffff)
    w.u8(keycode).u8(0).u8(0).u8(0)
    return w.finish()
  })
}

const emit_controls_notify = (state, changed) => {
  emit_to(state, XKB_EVENT_MASK.ControlsNotify, (client, firstEvent) => {
    const w = writer({ little: client.little, size: 32 })
    w.u8(firstEvent + XKB_EVENT.ControlsNotify).u8(XKB_EVENT.ControlsNotify).u16(client.sequence & 0xffff)
    w.u32(state.time).u8(DEVICE_ID).u8(4).u16(0)
    w.u32(changed).u32(ENABLED_CONTROLS).u32(0)
    w.u8(0).u8(0).u8(0).u8(0).u32(0)
    return w.finish()
  })
}

const emit_map_notify = (state) => {
  emit_to(state, XKB_EVENT_MASK.MapNotify, (client, firstEvent) => {
    const w = writer({ little: client.little, size: 32 })
    w.u8(firstEvent + XKB_EVENT.MapNotify).u8(XKB_EVENT.MapNotify).u16(client.sequence & 0xffff)
    w.u32(state.time).u8(DEVICE_ID).u8(0).u16(PRESENT)
    w.u8(KEYCODE_FIRST).u8(KEYCODE_LAST).u8(0).u8(KEY_TYPES.length)
    w.u8(KEYCODE_FIRST).u8(KEYCODE_COUNT).u8(KEYCODE_FIRST).u8(0)
    w.u8(KEYCODE_FIRST).u8(0).u8(KEYCODE_FIRST).u8(KEYCODE_COUNT)
    w.u8(KEYCODE_FIRST).u8(11).u8(KEYCODE_FIRST).u8(4)
    w.u16(VIRTUAL_MODS_MASK).u16(0)
    return w.finish()
  })
}
