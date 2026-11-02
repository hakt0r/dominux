// core/fonts — the font resource and text-extent requests.

import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { add_resource, client_owns, free_resource } from '../resources.js'
import { read_string } from './helpers.js'

const BUILTIN_FONTS = ['fixed', '6x13', '9x15', 'cursor']

const matches = (pattern, name) => {
  if (pattern === '' || pattern === '*') return true
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`).test(name)
}

const open_font = (ctx) => {
  const { state, client } = ctx
  const r = ctx.req.r
  const fid = r.u32()
  const length = r.u16()
  r.pad(2)
  const name = read_string(r, length)
  if (!client_owns(client, fid) || state.resources.has(fid)) return ctx.error(ERROR.IDChoice, fid)
  add_resource(state, client, fid, { type: 'font', name })
  return null
}

const close_font = (ctx) => {
  const id = ctx.req.r.u32()
  if (ctx.res(id, 'font') === null) return ctx.error(ERROR.Font, id)
  free_resource(ctx.state, id)
  return null
}

const write_char_info = (w, leftBearing, rightBearing, width, ascent, descent) =>
  w.i16(leftBearing).i16(rightBearing).i16(width).i16(ascent).i16(descent).u16(0)

const query_font = (ctx) => {
  const fid = ctx.req.r.u32()
  if (ctx.res(fid, 'font') === null) return ctx.error(ERROR.Font, fid)
  return ctx.reply(0, (w) => {
    write_char_info(w, 0, 7, 8, 11, 3).pad(4)
    write_char_info(w, 0, 7, 8, 11, 3).pad(4)
    w.u16(0).u16(255).u16(0).u16(0)
    w.u8(0).u8(0).u8(0).u8(1)
    w.i16(11).i16(3)
    w.u32(256)
    for (let code = 0; code < 256; code++) write_char_info(w, 0, 7, 8, 11, 3)
  })
}

const query_text_extents = (ctx) => {
  const { req } = ctx
  const r = req.r
  const fid = r.u32()
  if (ctx.res(fid, 'font') === null) return ctx.error(ERROR.Font, fid)
  const bytes = r.rest()
  const length = req.data !== 0 ? Math.max(0, bytes.length - 1) : bytes.length
  const width = length * 8
  return ctx.reply(0, (w) => {
    w.i16(11).i16(3).i16(11).i16(3).i32(width).i32(0).i32(width).pad(4)
  })
}

const list_fonts = (ctx) => {
  const r = ctx.req.r
  const maxNames = r.u16()
  const length = r.u16()
  const pattern = read_string(r, length)
  const names = BUILTIN_FONTS.filter((name) => matches(pattern, name)).slice(0, maxNames)
  return ctx.reply(0, (w) => {
    w.u16(names.length).pad(22)
    for (const name of names) w.u8(name.length).string8(name)
  })
}

const list_fonts_with_info = (ctx) => ctx.reply(0, (w) => w.u8(0))

const set_font_path = (ctx) => {
  const r = ctx.req.r
  const count = r.u16()
  r.pad(2)
  const paths = []
  for (let i = 0; i < count; i++) paths.push(read_string(r, r.u8()))
  ctx.state.fontPath = paths
  return null
}

const get_font_path = (ctx) =>
  ctx.reply(0, (w) => {
    const paths = ctx.state.fontPath ?? []
    w.u16(paths.length).pad(22)
    for (const path of paths) w.u8(path.length).string8(path)
  })

export const FONT_HANDLERS = {
  [CORE.OpenFont]: open_font,
  [CORE.CloseFont]: close_font,
  [CORE.QueryFont]: query_font,
  [CORE.QueryTextExtents]: query_text_extents,
  [CORE.ListFonts]: list_fonts,
  [CORE.ListFontsWithInfo]: list_fonts_with_info,
  [CORE.SetFontPath]: set_font_path,
  [CORE.GetFontPath]: get_font_path,
}
