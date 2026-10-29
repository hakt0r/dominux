// core/cursor — cursor resources sourced from pixmaps or font glyphs.

import { CORE, ERROR } from '../../protocol/opcodes.js'
import { add_resource, client_owns, free_resource } from '../resources.js'

const create_cursor = (ctx) => {
  const { state, client } = ctx
  const r = ctx.req.r
  const id = r.u32()
  const source = r.u32()
  const mask = r.u32()
  const fore = { red: r.u16(), green: r.u16(), blue: r.u16() }
  const back = { red: r.u16(), green: r.u16(), blue: r.u16() }
  const x = r.u16()
  const y = r.u16()
  if (ctx.res(source, 'pixmap') === null) return ctx.error(ERROR.Pixmap, source)
  if (mask !== 0 && ctx.res(mask, 'pixmap') === null) return ctx.error(ERROR.Pixmap, mask)
  if (!client_owns(client, id) || state.resources.has(id)) return ctx.error(ERROR.IDChoice, id)
  add_resource(state, client, id, { type: 'cursor', source, mask, x, y, fore, back })
  return null
}

const create_glyph_cursor = (ctx) => {
  const { state, client } = ctx
  const r = ctx.req.r
  const id = r.u32()
  const source = r.u32()
  const mask = r.u32()
  const sourceChar = r.u16()
  const maskChar = r.u16()
  const fore = { red: r.u16(), green: r.u16(), blue: r.u16() }
  const back = { red: r.u16(), green: r.u16(), blue: r.u16() }
  if (ctx.res(source, 'font') === null) return ctx.error(ERROR.Font, source)
  if (ctx.res(mask, 'font') === null) return ctx.error(ERROR.Font, mask)
  if (!client_owns(client, id) || state.resources.has(id)) return ctx.error(ERROR.IDChoice, id)
  add_resource(state, client, id, { type: 'cursor', source, mask, sourceChar, maskChar, fore, back })
  return null
}

const free_cursor = (ctx) => {
  const id = ctx.req.r.u32()
  if (ctx.res(id, 'cursor') === null) return ctx.error(ERROR.Cursor, id)
  free_resource(ctx.state, id)
  return null
}

const recolor_cursor = (ctx) => {
  const r = ctx.req.r
  const id = r.u32()
  const fore = { red: r.u16(), green: r.u16(), blue: r.u16() }
  const back = { red: r.u16(), green: r.u16(), blue: r.u16() }
  const cursor = ctx.res(id, 'cursor')
  if (cursor === null) return ctx.error(ERROR.Cursor, id)
  cursor.fore = fore
  cursor.back = back
  return null
}

export const CURSOR_HANDLERS = {
  [CORE.CreateCursor]: create_cursor,
  [CORE.CreateGlyphCursor]: create_glyph_cursor,
  [CORE.FreeCursor]: free_cursor,
  [CORE.RecolorCursor]: recolor_cursor,
}
