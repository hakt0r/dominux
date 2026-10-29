// XKEYBOARD 1.0 — state, controls, map and names for the core keyboard.

import { XKB } from '../protocol/xkb.js'
import { keyboard_mapping } from '../server/keymap.js'
import { state_mask } from '../server/input.js'

const KEYCODE_FIRST = 8
const KEYCODE_LAST = 255
const KEYCODE_COUNT = KEYCODE_LAST - KEYCODE_FIRST + 1
const SYMS_PER_KEYCODE = 2

export const extension = {
  name: 'XKEYBOARD',
  handle(ctx) {
    try {
      return route(ctx)
    } catch {
      return ctx.bad()
    }
  },
}

const route = (ctx) => {
  const r = ctx.req.r
  switch (ctx.req.data) {
    case XKB.UseExtension: return use_extension(ctx, r)
    case XKB.SelectEvents: return select_events(ctx, r)
    case XKB.Bell: return bell(ctx, r)
    case XKB.GetState: return get_state(ctx)
    case XKB.GetControls: return get_controls(ctx)
    case XKB.GetMap: return get_map(ctx, r)
    case XKB.GetNames: return get_names(ctx, r)
    case XKB.PerClientFlags: return per_client_flags(ctx, r)
    case XKB.GetDeviceInfo: return get_device_info(ctx, r)
    default: return ctx.bad()
  }
}

const use_extension = (ctx, r) => {
  r.u16()
  r.u16()
  const [major, minor] = ctx.extension.version
  return ctx.reply(1, (w) => { w.u32(major); w.u32(minor) })
}

const select_events = (ctx, r) => {
  r.rest()
  return null
}

const bell = (ctx, r) => {
  r.rest()
  return null
}

const modifiers = (ctx) => {
  const bytes = new Uint8Array(8)
  bytes[0] = state_mask(ctx.state) & 0xff
  return bytes
}

const get_state = (ctx) => {
  const mods = modifiers(ctx)
  return ctx.reply(0, (w) => {
    w.bytes(mods).bytes(mods).bytes(new Uint8Array(8)).bytes(new Uint8Array(8)).bytes(new Uint8Array(8))
    w.u8(0).u8(0).u8(0)
    w.u16(ctx.state.input.pointer.buttons)
  })
}

const get_controls = (ctx) =>
  ctx.reply(0, (w) => {
    w.u16(0x02).u16(0).u16(0)
    w.u16(660).u16(40)
    w.u16(KEYCODE_COUNT)
    for (let code = KEYCODE_FIRST; code <= KEYCODE_LAST; code++) w.u8(code)
    w.pad(2)
  })

const get_map = (ctx, r) => {
  r.u16()
  r.u16()
  r.rest()
  const mapping = keyboard_mapping(KEYCODE_FIRST, KEYCODE_COUNT, SYMS_PER_KEYCODE)
  return ctx.reply(0, (w) => {
    w.u8(SYMS_PER_KEYCODE).u8(0).u16(KEYCODE_COUNT * SYMS_PER_KEYCODE)
    w.u16(KEYCODE_COUNT).u16(8).pad(2)
    for (const symbol of mapping) w.u32(symbol)
  })
}

const names = () => ['evdev', 'complete', 'complete', 'us', 'pc105']

const get_names = (ctx, r) => {
  r.u16()
  r.u32()
  r.rest()
  return ctx.reply(0, (w) => {
    w.u32(0x7f)
    w.u16(0).u16(0).u16(0).u16(0)
    for (const name of names()) {
      w.u8(name.length)
      w.string8(name)
    }
    w.align()
  })
}

const per_client_flags = (ctx, r) => {
  r.rest()
  return ctx.reply(0, (w) => w.u32(0).u32(0).u32(0).u32(0))
}

const get_device_info = (ctx, r) => {
  r.rest()
  return ctx.reply(0, (w) => {
    w.u16(0x3).u16(0x3).u16(1).u16(1)
    w.u8(1).u8(0).u8(0).u8(0)
    w.u16(0).u16(0).u16(0).u16(0)
  })
}
