// core/draw_text — PolyText and ImageText requests.

import { CORE, ERROR } from '../../protocol/opcodes.js'
import { mark_damage } from '../damage.js'

const resolve = (ctx, drawableId, gcId) => {
  const drawable = ctx.res(drawableId, 'drawable')
  if (drawable === null) return { error: ctx.error(ERROR.Drawable, drawableId) }
  const gc = ctx.res(gcId, 'gc')
  if (gc === null) return { error: ctx.error(ERROR.GContext, gcId) }
  return { drawable, gc }
}

const text_damage = (state, id, x, y, chars) => {
  if (chars <= 0) return
  mark_damage(state, id, x, y, chars * 8, 12)
}

const read_poly_items = (r, unit) => {
  const items = []
  let chars = 0
  while (r.remaining >= 2) {
    const length = r.u8()
    if (length === 255) {
      r.skip(4)
      continue
    }
    const delta = r.u8()
    const bytes = r.take(length * unit)
    items.push({ delta, bytes })
    chars += length
  }
  return { items, chars }
}

const poly_text8 = (ctx) => {
  const r = ctx.req.r
  const drawableId = r.u32()
  const gcId = r.u32()
  const x = r.i16()
  const y = r.i16()
  const settled = resolve(ctx, drawableId, gcId)
  if (settled.error !== undefined) return settled.error
  const { items, chars } = read_poly_items(r, 1)
  text_damage(ctx.state, drawableId, x, y, chars)
  ctx.state.backend?.text?.(ctx.state, { drawable: settled.drawable, gc: settled.gc, x, y, items, width: 8 })
  return null
}

const poly_text16 = (ctx) => {
  const r = ctx.req.r
  const drawableId = r.u32()
  const gcId = r.u32()
  const x = r.i16()
  const y = r.i16()
  const settled = resolve(ctx, drawableId, gcId)
  if (settled.error !== undefined) return settled.error
  const { items, chars } = read_poly_items(r, 2)
  text_damage(ctx.state, drawableId, x, y, chars)
  ctx.state.backend?.text?.(ctx.state, { drawable: settled.drawable, gc: settled.gc, x, y, items, width: 16 })
  return null
}

const image_text8 = (ctx) => {
  const r = ctx.req.r
  const drawableId = r.u32()
  const gcId = r.u32()
  const x = r.i16()
  const y = r.i16()
  const length = r.u8()
  const bytes = r.take(length)
  r.align()
  const settled = resolve(ctx, drawableId, gcId)
  if (settled.error !== undefined) return settled.error
  text_damage(ctx.state, drawableId, x, y, length)
  ctx.state.backend?.text?.(ctx.state, { drawable: settled.drawable, gc: settled.gc, x, y, items: [{ delta: 0, bytes }], width: 8 })
  return null
}

const image_text16 = (ctx) => {
  const r = ctx.req.r
  const drawableId = r.u32()
  const gcId = r.u32()
  const x = r.i16()
  const y = r.i16()
  const length = r.u8()
  const bytes = r.take(length * 2)
  r.align()
  const settled = resolve(ctx, drawableId, gcId)
  if (settled.error !== undefined) return settled.error
  text_damage(ctx.state, drawableId, x, y, length)
  ctx.state.backend?.text?.(ctx.state, { drawable: settled.drawable, gc: settled.gc, x, y, items: [{ delta: 0, bytes }], width: 16 })
  return null
}

export const DRAW_TEXT_HANDLERS = {
  [CORE.PolyText8]: poly_text8,
  [CORE.PolyText16]: poly_text16,
  [CORE.ImageText8]: image_text8,
  [CORE.ImageText16]: image_text16,
}
