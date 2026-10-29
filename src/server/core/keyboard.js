// core/keyboard — keymap, keyboard control, pointer control and modifiers.

import { CORE } from '../../protocol/opcodes.js'
import { keyboard_mapping, modifier_map } from '../keymap.js'

const change_keyboard_mapping = (ctx) => {
  const r = ctx.req.r
  const count = ctx.req.data
  const firstKeycode = r.u8()
  const per = r.u8()
  r.pad(1)
  const keysyms = []
  for (let i = 0; i < count * per; i++) keysyms.push(r.u32())
  ctx.state.keyboardMapping = { firstKeycode, per, keysyms }
  return null
}

const get_keyboard_mapping = (ctx) => {
  const r = ctx.req.r
  const firstKeycode = r.u8()
  const count = r.u8()
  r.pad(2)
  const per = 2
  const mapping = keyboard_mapping(firstKeycode, count, per)
  return ctx.reply(0, (w) => {
    w.u8(per).pad(24)
    for (const keysym of mapping) w.u32(keysym)
  })
}

const change_keyboard_control = (ctx) => {
  ctx.req.r.u32()
  ctx.req.r.rest()
  return null
}

const get_keyboard_control = (ctx) =>
  ctx.reply(0, (w) => {
    w.u8(1).u8(0).pad(32)
    w.u8(50).u16(400).u16(100).u32(0)
  })

const change_pointer_control = (ctx) => {
  const r = ctx.req.r
  r.i16()
  r.i16()
  r.i16()
  r.u8()
  r.u8()
  return null
}

const get_pointer_control = (ctx) =>
  ctx.reply(0, (w) => w.u16(1).u16(1).u16(0))

const set_pointer_mapping = (ctx) => {
  const count = ctx.req.data
  ctx.state.pointerMap = Array.from(ctx.req.r.take(count))
  return null
}

const get_pointer_mapping = (ctx) => {
  const map = ctx.state.pointerMap ?? [1, 2, 3]
  return ctx.reply(0, (w) => w.u8(map.length).bytes(Uint8Array.from(map)))
}

const set_modifier_mapping = (ctx) => {
  ctx.req.r.rest()
  return null
}

const get_modifier_mapping = (ctx) => {
  const map = modifier_map()
  const groups = [map.shift, map.lock, map.control, map.mod1, map.mod2, map.mod3, map.mod4, map.mod5]
  const per = Math.max(...groups.map((group) => group.length), 1)
  const keycodes = new Uint8Array(per * 8)
  groups.forEach((group, index) => {
    for (let i = 0; i < group.length && i < per; i++) keycodes[index * per + i] = group[i]
  })
  return ctx.reply(0, (w) => w.u8(per).pad(1).bytes(keycodes))
}

export const KEYBOARD_HANDLERS = {
  [CORE.ChangeKeyboardMapping]: change_keyboard_mapping,
  [CORE.GetKeyboardMapping]: get_keyboard_mapping,
  [CORE.ChangeKeyboardControl]: change_keyboard_control,
  [CORE.GetKeyboardControl]: get_keyboard_control,
  [CORE.ChangePointerControl]: change_pointer_control,
  [CORE.GetPointerControl]: get_pointer_control,
  [CORE.SetPointerMapping]: set_pointer_mapping,
  [CORE.GetPointerMapping]: get_pointer_mapping,
  [CORE.SetModifierMapping]: set_modifier_mapping,
  [CORE.GetModifierMapping]: get_modifier_mapping,
}
