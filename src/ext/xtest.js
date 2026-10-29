// XTEST 2.2 — synthetic pointer and keyboard input.

import { XTEST } from '../protocol/xtest.js'
import { motion, button, key } from '../server/input.js'

export const extension = {
  name: 'XTEST',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case XTEST.GetVersion: return get_version(ctx)
      case XTEST.CompareCursor: return compare_cursor(ctx, r)
      case XTEST.FakeInput: return fake_input(ctx, r)
      case XTEST.GrabControl: return grab_control(ctx, r)
      default: return ctx.bad()
    }
  },
}

const get_version = (ctx) => {
  const [major, minor] = ctx.extension.version
  return ctx.reply(0, (w) => w.u16(major).u16(minor))
}

const compare_cursor = (ctx, r) => {
  r.u32()
  r.u32()
  return ctx.reply(0)
}

const is_pressed = (state, number) => (state.input.pointer.buttons & (1 << (number - 1))) === 0

const fake_input = (ctx, r) => {
  const type = r.u8()
  const detail = r.u8()
  r.skip(2)
  const time = r.u32()
  const root = r.u32()
  r.skip(8)
  const rootX = r.i16()
  const rootY = r.i16()
  r.skip(8)
  ctx.state.time = time
  if (type === 0 || type === 6) motion(ctx.state, rootX, rootY)
  else if (type === 1) button(ctx.state, detail, is_pressed(ctx.state, detail))
  else if (type === 4) button(ctx.state, detail, true)
  else if (type === 5) button(ctx.state, detail, false)
  else if (type === 2) key(ctx.state, detail, true)
  else if (type === 3) key(ctx.state, detail, false)
  void root
  return null
}

const grab_control = (ctx, r) => {
  r.skip(3)
  r.u32()
  r.u8()
  r.skip(3)
  return null
}
