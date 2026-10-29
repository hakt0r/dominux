// core/cursor — cursor resources sourced from pixmaps or font glyphs.

import { CORE, ERROR } from '../../protocol/opcodes.js'
import { add_resource, client_owns, free_resource } from '../resources.js'
import { cursor_from_pixmaps, set_cursor } from '../../backend/cursor.js'

const the_error = (error) => error

const install = (state, cursor) => {
  const source = state.resources.get(cursor.source) ?? null
  state.cursor = { ...cursor, hotspotX: cursor.x ?? 0, hotspotY: cursor.y ?? 0, width: source?.width ?? 24, height: source?.height ?? 24 }
  const right = (value) => Math.round((value / 65535) * 255)
  const fore = (color) => ({ r: right(color.red), g: right(color.green), b: right(color.blue), a: 255 })
  const back = (color) => ({ r: right(color.red), g: right(color.green), b: right(color.blue), a: 255 })
  const mask = cursor.mask === 0 ? null : state.resources.get(cursor.mask) ?? null
  cursor_from_pixmaps(state, source, mask, fore(cursor.fore), back(cursor.back), cursor.x ?? 0, cursor.y ?? 0).catch(the_error)
}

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
  install(state, state.resources.get(id))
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
  if (ctx.state.cursor?.id === id) set_cursor(ctx.state, 'default')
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
  install(ctx.state, cursor)
  return null
}

export const CURSOR_HANDLERS = {
  [CORE.CreateCursor]: create_cursor,
  [CORE.CreateGlyphCursor]: create_glyph_cursor,
  [CORE.FreeCursor]: free_cursor,
  [CORE.RecolorCursor]: recolor_cursor,
}
