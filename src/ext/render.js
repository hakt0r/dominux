// RENDER 0.11 — pictures, compositing, glyphs and the PictFormat query.

import { RENDER, RENDER_ERROR } from '../protocol/render.js'
import {
  PICT_FORMATS,
  create_picture,
  free_picture,
  picture_format,
  write_pict_format,
  write_pict_depth,
  read_picture_values,
  read_glyphs,
  drop_glyphs,
  read_linear_gradient,
  read_radial_gradient,
  read_conical_gradient,
} from '../server/pictures.js'
import { mark_damage } from '../server/damage.js'
import { rect } from '../server/regions.js'

const BAD_ID_CHOICE = 14
const BAD_DRAWABLE = 9
const BAD_PICTURE = RENDER_ERROR.BadPicture
const BAD_GLYPH_SET = RENDER_ERROR.BadGlyphSet

export const extension = {
  name: 'RENDER',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case RENDER.QueryVersion: return query_version(ctx, r)
      case RENDER.QueryPictFormats: return query_formats(ctx)
      case RENDER.QueryPictIndexValues: return query_index_values(ctx, r)
      case RENDER.CreatePicture: return create(ctx, r)
      case RENDER.ChangePicture: return change(ctx, r)
      case RENDER.SetPictureClipRectangles: return set_clip(ctx, r)
      case RENDER.FreePicture: return free(ctx, r)
      case RENDER.Composite: return composite(ctx, r)
      case RENDER.FillRectangles: return fill_rectangles(ctx, r)
      case RENDER.CreateSolidFill: return solid_fill(ctx, r)
      case RENDER.CreateLinearGradient: return linear_gradient(ctx, r)
      case RENDER.CreateRadialGradient: return radial_gradient(ctx, r)
      case RENDER.CreateConicalGradient: return conical_gradient(ctx, r)
      case RENDER.CreateGlyphSet: return create_glyph_set(ctx, r)
      case RENDER.ReferenceGlyphSet: return reference_glyph_set(ctx, r)
      case RENDER.FreeGlyphSet: return free_glyph_set(ctx, r)
      case RENDER.AddGlyphs: return add_glyphs(ctx, r)
      case RENDER.FreeGlyphs: return free_glyphs(ctx, r)
      case RENDER.CompositeGlyphs8: return composite_glyphs(ctx, r, 1)
      case RENDER.CompositeGlyphs16: return composite_glyphs(ctx, r, 2)
      case RENDER.CompositeGlyphs32: return composite_glyphs(ctx, r, 4)
      case RENDER.CreateCursor: return create_cursor(ctx, r)
      case RENDER.Trapezoids: return trapezoids(ctx, r)
      case RENDER.Triangles: return polygon(ctx, r, 'triangles', 24)
      case RENDER.TriStrip: return polygon(ctx, r, 'tri_strip', 8)
      case RENDER.TriFan: return polygon(ctx, r, 'tri_fan', 8)
      default: return ctx.bad()
    }
  },
}

const query_version = (ctx, r) => {
  const client_major = r.u32()
  const client_minor = r.u32()
  const [major, minor] = ctx.extension.version
  const version = client_major === major ? [major, Math.min(client_minor, minor)] : (client_major < major ? [client_major, client_minor] : [major, minor])
  return ctx.reply(version[0], (w) => { w.u32(version[0]); w.u32(version[1]) })
}

const query_formats = (ctx) => {
  const screen = ctx.state.screen
  const visuals = screen.depths.reduce((sum, depth) => sum + depth.visuals.length, 0)
  return ctx.reply(0, (w) => {
    w.u32(PICT_FORMATS.length).u32(1).u32(screen.depths.length).u32(visuals).u32(1)
    for (const format of PICT_FORMATS) write_pict_format(w, format)
    w.u32(screen.depths.length).u32(picture_format(screen.rootDepth).id)
    for (const depth of screen.depths) write_pict_depth(w, depth)
    w.u32(5)
  })
}

const query_index_values = (ctx, r) => {
  r.u32()
  const map = ctx.state.resources.get(ctx.state.screen.defaultColormap)
  const entries = map?.entries ?? new Map()
  return ctx.reply(0, (w) => {
    w.u32(entries.size)
    for (const [pixel, color] of entries) w.u32(pixel).u16(color.red).u16(color.green).u16(color.blue).u16(0xffff)
  })
}

const create = (ctx, r) => {
  const pid = r.u32()
  const drawable = r.u32()
  const format = r.u32()
  const values = read_picture_values(r, r.u32())
  if (ctx.res(drawable, 'drawable') === null) return ctx.error(BAD_DRAWABLE, drawable)
  if (ctx.state.resources.has(pid)) return ctx.error(BAD_ID_CHOICE, pid)
  create_picture(ctx.state, ctx.client, pid, drawable, format, values)
  return null
}

const change = (ctx, r) => {
  const id = r.u32()
  const values = read_picture_values(r, r.u32())
  const picture = ctx.res(id, 'picture')
  if (picture === null) return ctx.error(BAD_PICTURE, id)
  picture.values = { ...picture.values, ...values }
  return null
}

const set_clip = (ctx, r) => {
  const id = r.u32()
  const picture = ctx.res(id, 'picture')
  const xOrigin = r.i16()
  const yOrigin = r.i16()
  const rectangles = []
  while (r.remaining >= 8) rectangles.push(rect(r.i16(), r.i16(), r.u16(), r.u16()))
  if (picture === null) return ctx.error(BAD_PICTURE, id)
  picture.values.clip = { xOrigin, yOrigin, rectangles }
  return null
}

const free = (ctx, r) => {
  const id = r.u32()
  if (ctx.res(id, 'picture') === null) return ctx.error(BAD_PICTURE, id)
  free_picture(ctx.state, id)
  return null
}

const mark_drawable = (state, dst, x = 0, y = 0) => {
  const drawable = state.resources.get(dst)
  mark_damage(state, dst, x, y, drawable?.width ?? 0, drawable?.height ?? 0)
}

const composite = (ctx, r) => {
  const op = r.u8()
  r.pad(3)
  const src = r.u32()
  const mask = r.u32()
  const dst = r.u32()
  const srcX = r.i16()
  const srcY = r.i16()
  const maskX = r.i16()
  const maskY = r.i16()
  const dstX = r.i16()
  const dstY = r.i16()
  const width = r.u16()
  const height = r.u16()
  mark_damage(ctx.state, dst, dstX, dstY, width, height)
  ctx.state.backend?.composite?.(ctx.state, { op, src, mask, dst, srcX, srcY, maskX, maskY, dstX, dstY, width, height })
  return null
}

const fill_rectangles = (ctx, r) => {
  const op = r.u8()
  r.pad(3)
  const dst = r.u32()
  const color = r.u32()
  const rectangles = []
  while (r.remaining >= 8) {
    const box = rect(r.i16(), r.i16(), r.u16(), r.u16())
    rectangles.push(box)
    mark_damage(ctx.state, dst, box.x, box.y, box.width, box.height)
  }
  ctx.state.backend?.fill_rectangles?.(ctx.state, { op, dst, color, rectangles })
  return null
}

const create_source = (ctx, pid, source) => {
  if (ctx.state.resources.has(pid)) return ctx.error(BAD_ID_CHOICE, pid)
  const picture = create_picture(ctx.state, ctx.client, pid, 0, picture_format(32).id, {})
  if (picture !== null) picture.source = source
  return null
}

const solid_fill = (ctx, r) => create_source(ctx, r.u32(), { type: 'solid', color: r.u32() })

const linear_gradient = (ctx, r) => {
  const pid = r.u32()
  return create_source(ctx, pid, read_linear_gradient(r))
}

const radial_gradient = (ctx, r) => {
  const pid = r.u32()
  return create_source(ctx, pid, read_radial_gradient(r))
}

const conical_gradient = (ctx, r) => {
  const pid = r.u32()
  return create_source(ctx, pid, read_conical_gradient(r))
}

const create_glyph_set = (ctx, r) => {
  const id = r.u32()
  const format = r.u32()
  if (ctx.state.resources.has(id)) return ctx.error(BAD_ID_CHOICE, id)
  ctx.state.resources.set(id, { type: 'glyphset', id, owner: ctx.client.id, format, glyphs: new Map() })
  return null
}

const reference_glyph_set = (ctx, r) => {
  const id = r.u32()
  const existing = r.u32()
  const target = ctx.res(existing, 'glyphset')
  if (target === null) return ctx.error(BAD_GLYPH_SET, existing)
  if (ctx.state.resources.has(id)) return ctx.error(BAD_ID_CHOICE, id)
  ctx.state.resources.set(id, { ...target, id, owner: ctx.client.id, glyphs: target.glyphs })
  return null
}

const free_glyph_set = (ctx, r) => {
  const id = r.u32()
  if (ctx.res(id, 'glyphset') === null) return ctx.error(BAD_GLYPH_SET, id)
  ctx.state.resources.delete(id)
  return null
}

const add_glyphs = (ctx, r) => {
  const id = r.u32()
  const glyphset = ctx.res(id, 'glyphset')
  if (glyphset === null) return ctx.error(BAD_GLYPH_SET, id)
  read_glyphs(glyphset, r)
  return null
}

const free_glyphs = (ctx, r) => {
  const id = r.u32()
  const glyphset = ctx.res(id, 'glyphset')
  if (glyphset === null) return ctx.error(BAD_GLYPH_SET, id)
  drop_glyphs(glyphset, r)
  return null
}

const composite_glyphs = (ctx, r, size) => {
  const op = r.u8()
  r.pad(3)
  const src = r.u32()
  const dst = r.u32()
  const maskFormat = r.u32()
  const glyphset = r.u32()
  const srcX = r.i16()
  const srcY = r.i16()
  let more = true
  while (more && r.remaining >= 4) {
    const length = r.u8()
    r.skip(size === 1 ? 3 : 5)
    r.skip((length & 0x7f) * size)
    more = (length & 0x80) !== 0
  }
  mark_drawable(ctx.state, dst, srcX, srcY)
  ctx.state.backend?.composite_glyphs?.(ctx.state, { op, src, dst, maskFormat, glyphset, srcX, srcY })
  return null
}

const create_cursor = (ctx, r) => {
  const id = r.u32()
  const source = r.u32()
  const mask = r.u32()
  const x = r.i16()
  const y = r.i16()
  if (ctx.res(source, 'picture') === null || ctx.res(mask, 'picture') === null) return ctx.error(BAD_PICTURE, source)
  if (ctx.state.resources.has(id)) return ctx.error(BAD_ID_CHOICE, id)
  ctx.state.resources.set(id, { type: 'cursor', id, owner: ctx.client.id, source, mask, x, y })
  return null
}

const trapezoids = (ctx, r) => {
  const op = r.u8()
  r.pad(3)
  const src = r.u32()
  const dst = r.u32()
  const maskFormat = r.u32()
  const srcX = r.i16()
  const srcY = r.i16()
  while (r.remaining >= 36) r.skip(36)
  mark_drawable(ctx.state, dst, srcX, srcY)
  ctx.state.backend?.trapezoids?.(ctx.state, { op, src, dst, srcX, srcY, maskFormat })
  return null
}

const polygon = (ctx, r, method, element) => {
  const op = r.u8()
  r.pad(3)
  const src = r.u32()
  const dst = r.u32()
  const maskFormat = r.u32()
  const srcX = r.i16()
  const srcY = r.i16()
  while (r.remaining >= element) r.skip(element)
  mark_drawable(ctx.state, dst, srcX, srcY)
  ctx.state.backend?.[method]?.(ctx.state, { op, src, dst, srcX, srcY, maskFormat })
  return null
}
