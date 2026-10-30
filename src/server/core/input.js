// core/input — pointer position, focus, motion history and keymap queries.

import { CORE, ERROR, EVENT, EVENT_MASK, FOCUS, NOTIFY_DETAIL, NOTIFY_MODE } from '../../protocol/opcodes.js'
import { focus_event } from '../../protocol/events.js'
import { state_mask, warp, set_focus } from '../input.js'
import { deliver_masked } from '../events.js'
import { absolute_position, root_of } from '../windows.js'

const child_at = (state, window, x, y) => {
  for (let i = window.children.length - 1; i >= 0; i--) {
    const child = state.resources.get(window.children[i])
    if (child === undefined || !child.mapped || child.class === 2) continue
    if (x < child.x || y < child.y || x >= child.x + child.width || y >= child.y + child.height) continue
    return child.id
  }
  return 0
}

const query_pointer = (ctx) => {
  const { state } = ctx
  const id = ctx.req.r.u32()
  const window = ctx.res(id, 'window')
  if (window === null) return ctx.error(ERROR.Window, id)
  const root = root_of(state, window)
  const pointer = state.input.pointer
  const origin = absolute_position(state, window)
  const winX = pointer.x - origin.x
  const winY = pointer.y - origin.y
  return ctx.reply(0, (w) => {
    w.u8(1).pad(3)
    w.u32(root?.id ?? 0).u32(child_at(state, window, winX, winY))
    w.i16(pointer.x).i16(pointer.y).i16(winX).i16(winY)
    w.u16(state_mask(state)).pad(2)
  })
}

const get_motion_events = (ctx) => {
  const { state } = ctx
  const r = ctx.req.r
  const id = r.u32()
  const start = r.u32()
  const stop = r.u32()
  if (ctx.res(id, 'window') === null) return ctx.error(ERROR.Window, id)
  const history = state.motionHistory ?? []
  const events = history.filter((event) => event.time >= start && event.time <= stop)
  return ctx.reply(0, (w) => {
    w.u32(events.length).pad(20)
    for (const event of events) w.u32(event.time).i16(event.x).i16(event.y)
  })
}

const translate_coordinates = (ctx) => {
  const { state } = ctx
  const r = ctx.req.r
  const srcId = r.u32()
  const dstId = r.u32()
  const srcX = r.i16()
  const srcY = r.i16()
  const src = ctx.res(srcId, 'window')
  if (src === null) return ctx.error(ERROR.Window, srcId)
  const dst = ctx.res(dstId, 'window')
  if (dst === null) return ctx.error(ERROR.Window, dstId)
  const from = absolute_position(state, src)
  const to = absolute_position(state, dst)
  const x = from.x + srcX - to.x
  const y = from.y + srcY - to.y
  return ctx.reply(0, (w) => {
    w.u8(1).pad(3).u32(child_at(state, dst, x, y)).i16(x).i16(y)
  })
}

const warp_pointer = (ctx) => {
  const { state } = ctx
  const r = ctx.req.r
  const srcId = r.u32()
  const dstId = r.u32()
  r.i16()
  r.i16()
  r.u16()
  r.u16()
  const dstX = r.i16()
  const dstY = r.i16()
  if (srcId !== 0 && ctx.res(srcId, 'window') === null) return ctx.error(ERROR.Window, srcId)
  if (dstId === 0) {
    warp(state, dstX, dstY)
    return null
  }
  const dst = ctx.res(dstId, 'window')
  if (dst === null) return ctx.error(ERROR.Window, dstId)
  const origin = absolute_position(state, dst)
  warp(state, origin.x + dstX, origin.y + dstY)
  return null
}

const focus_window = (ctx, id) => {
  if (id === FOCUS.None || id === FOCUS.PointerRoot) return null
  return ctx.res(id, 'window')
}

const notify_focus = (state, window, type) =>
  deliver_masked(state, window, EVENT_MASK.FocusChange, (client, seq) =>
    focus_event(type, seq, { detail: NOTIFY_DETAIL.Nonlinear, event: window.id, mode: NOTIFY_MODE.Normal }, client.little))

const set_input_focus = (ctx) => {
  const r = ctx.req.r
  const revertTo = ctx.req.data
  const focus = r.u32()
  r.u32()
  if (focus !== FOCUS.None && focus !== FOCUS.PointerRoot && ctx.res(focus, 'window') === null)
    return ctx.error(ERROR.Window, focus)
  const previous = focus_window(ctx, ctx.state.input.keyboard.focus)
  const next = focus_window(ctx, focus)
  if (previous !== null && previous !== next) notify_focus(ctx.state, previous, EVENT.FocusOut)
  set_focus(ctx.state, focus, revertTo)
  if (next !== null) notify_focus(ctx.state, next, EVENT.FocusIn)
  return null
}

const get_input_focus = (ctx) => {
  const keyboard = ctx.state.input.keyboard
  return ctx.reply(keyboard.revertTo, (w) => w.u32(keyboard.focus))
}

const query_keymap = (ctx) => {
  const bits = new Uint8Array(32)
  for (const code of ctx.state.input.keysDown ?? []) {
    if (code < 0 || code > 255) continue
    bits[code >> 3] |= 1 << (code & 7)
  }
  return ctx.reply(0, (w) => w.bytes(bits))
}

const bell = (ctx) => {
  ctx.state.lastBell = (ctx.req.data << 24) >> 24
  return null
}

export const INPUT_HANDLERS = {
  [CORE.QueryPointer]: query_pointer,
  [CORE.GetMotionEvents]: get_motion_events,
  [CORE.TranslateCoordinates]: translate_coordinates,
  [CORE.WarpPointer]: warp_pointer,
  [CORE.SetInputFocus]: set_input_focus,
  [CORE.GetInputFocus]: get_input_focus,
  [CORE.QueryKeymap]: query_keymap,
  [CORE.Bell]: bell,
}
