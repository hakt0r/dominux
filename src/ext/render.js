// RENDER 0.11 — pictures, compositing, gradients and the PictFormat query.

import { RENDER, RENDER_ERROR, PICT_OP } from '../protocol/render.js'
import {
  PICT_FORMATS, create_picture, free_picture, picture_format, write_pict_format, write_pict_depth,
  read_picture_values, read_linear_gradient, read_radial_gradient, read_conical_gradient, gradient_pixels,
} from '../server/pictures.js'
import { mark_damage } from '../server/damage.js'
import { rect, extents, intersect_rect } from '../server/regions.js'
import { fill, image as paint_image, mask as paint_mask, triangles as paint_triangles, renderer_of } from '../server/render_ops.js'
import { trapezoids, polygon } from './render-shapes.js'
import { drawable_image } from '../server/drawables.js'
import { ensure_atlas } from '../backend/glyphs.js'
import {
  create_glyph_set, reference_glyph_set, free_glyph_set, add_glyphs, free_glyphs, composite_glyphs,
} from './render-glyphs.js'

const BAD_ID_CHOICE = 14
const BAD_DRAWABLE = 9
const BAD_PICTURE = RENDER_ERROR.BadPicture
const GRADIENT_WIDTH = 256
const FULL = 0xff
const the_error = (error) => error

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
      case RENDER.CompositeGlyphs8: return composite_glyphs(ctx, r, 1, GLYPH_DRAW)
      case RENDER.CompositeGlyphs16: return composite_glyphs(ctx, r, 2, GLYPH_DRAW)
      case RENDER.CompositeGlyphs32: return composite_glyphs(ctx, r, 4, GLYPH_DRAW)
      case RENDER.CreateCursor: return create_cursor(ctx, r)
      case RENDER.Trapezoids: return trapezoids(ctx, r, SHAPE_DRAW)
      case RENDER.Triangles: return polygon(ctx, r, 'triangles', 24, SHAPE_DRAW)
      case RENDER.TriStrip: return polygon(ctx, r, 'tri_strip', 8, SHAPE_DRAW)
      case RENDER.TriFan: return polygon(ctx, r, 'tri_fan', 8, SHAPE_DRAW)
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

const drawable_record = (state, picture) => {
  if (picture === null || picture.drawable === 0) return null
  const record = state.resources.get(picture.drawable)
  return record !== undefined && (record.type === 'window' || record.type === 'pixmap') ? record : null
}

const clip_of = (picture, box) => {
  const clip = picture.values.clip
  if (clip === undefined || clip === null) return box ?? undefined
  const bounds = extents(clip.rectangles)
  if (bounds === null) return null
  return box === null || box === undefined ? bounds : intersect_rect(box, bounds)
}

const BLEND_OPS = new Map([
  [PICT_OP.Clear, 'src'],
  [PICT_OP.Src, 'src'],
  [PICT_OP.Over, 'over'],
  [PICT_OP.In, 'in'],
  [PICT_OP.Out, 'out'],
  [PICT_OP.Atop, 'atop'],
  [PICT_OP.Xor, 'xor'],
  [PICT_OP.Add, 'add'],
])

const blend_of = (op) => BLEND_OPS.get(op) ?? 'over'

const channel = (value) => Math.max(0, Math.min(FULL, Math.round((value ?? 0xffff) / 0x101)))

const packed_color = (color) =>
  ((channel(color.alpha) << 24) | (channel(color.red) << 16) | (channel(color.green) << 8) | channel(color.blue)) >>> 0

const rgba_of = (pixel) => ({
  r: ((pixel >>> 16) & FULL) / FULL,
  g: ((pixel >>> 8) & FULL) / FULL,
  b: (pixel & FULL) / FULL,
  a: ((pixel >>> 24) & FULL) / FULL,
})

const mark = (state, drawable, box) => {
  if (box === null || box === undefined) return
  mark_damage(state, drawable, box.x, box.y, box.width, box.height)
}

const damage_box = (box, clip) => (clip === undefined ? box : intersect_rect(box, clip))

const gradient_image = (ctx, picture) => {
  const renderer = renderer_of(ctx.state)
  if (renderer === null) return null
  const cached = picture.gradientImage
  if (cached !== undefined && cached.renderer === renderer) return cached.image
  const image = renderer.image(GRADIENT_WIDTH, 1)
  if (image === null || image === undefined || image instanceof Error) return null
  const bytes = gradient_pixels(picture.source.stops ?? [], GRADIENT_WIDTH)
  Promise.resolve(renderer.upload(image, {
    x: 0, y: 0, width: GRADIENT_WIDTH, height: 1, stride: GRADIENT_WIDTH * 4, bytes,
  })).catch(the_error)
  picture.gradientImage = { renderer, image }
  return image
}

const source_layer = (ctx, picture) => {
  if (picture === null) return null
  if (picture.source !== null) return picture.source.type === 'solid' ? picture.source : { type: 'gradient', picture }
  const record = drawable_record(ctx.state, picture)
  if (record === null) return null
  const image = drawable_image(ctx.state, record)
  return image === null ? null : { type: 'image', image }
}

const mask_layer = (ctx, picture) => {
  const layer = source_layer(ctx, picture)
  if (layer === null || layer.type === 'solid') return null
  const image = layer.type === 'image' ? layer.image : gradient_image(ctx, layer.picture)
  return image === null ? null : { image }
}

const source_color = (ctx, picture) => {
  const layer = source_layer(ctx, picture)
  return layer !== null && layer.type === 'solid' ? packed_color(layer.color) : 0xffffffff
}

const draw_source = (ctx, dest, source, mask, coords) => {
  const layer = source_layer(ctx, source)
  if (layer === null) return
  const pixel = layer.type === 'solid' ? packed_color(layer.color) : 0xffffffff
  if (layer.type === 'solid') {
    if (mask !== null) {
      paint_mask(ctx.state, dest.target, mask.image,
        { x: coords.maskX, y: coords.maskY, width: dest.box.width, height: dest.box.height },
        dest.box, pixel, dest.blend, dest.clip)
      return
    }
    fill(ctx.state, dest.target, dest.box, pixel, dest.blend, dest.clip)
    return
  }
  const image = layer.type === 'image' ? layer.image : gradient_image(ctx, layer.picture)
  if (image === null) return
  const src = layer.type === 'gradient'
    ? { x: 0, y: 0, width: image.width, height: image.height }
    : { x: coords.srcX, y: coords.srcY, width: dest.box.width, height: dest.box.height }
  const opts = mask === null
    ? { clip: dest.clip }
    : { clip: dest.clip, mask: mask.image, maskSrc: { x: coords.maskX, y: coords.maskY, width: dest.box.width, height: dest.box.height } }
  paint_image(ctx.state, dest.target, image, src, dest.box, dest.blend, opts)
}

const clear = (state, dest) => {
  const renderer = renderer_of(state)
  const target = drawable_image(state, dest.target)
  if (renderer === null || target === null) return
  const op = {
    kind: 'fill', target, x: dest.box.x, y: dest.box.y, width: dest.box.width, height: dest.box.height,
    color: { r: 0, g: 0, b: 0, a: 0 }, op: 'src',
  }
  renderer.queue(dest.clip === undefined ? op : { ...op, clip: dest.clip })
}

const compose_request = (ctx, srcId, maskId, dstId) => {
  const source = ctx.res(srcId, 'picture')
  const mask = maskId === 0 ? null : ctx.res(maskId, 'picture')
  const picture = ctx.res(dstId, 'picture')
  if (source === null) return { error: ctx.error(BAD_PICTURE, srcId) }
  if (maskId !== 0 && mask === null) return { error: ctx.error(BAD_PICTURE, maskId) }
  if (picture === null) return { error: ctx.error(BAD_PICTURE, dstId) }
  const target = drawable_record(ctx.state, picture)
  if (target === null) return { error: ctx.error(BAD_DRAWABLE, picture.drawable) }
  return { source, mask, picture, target }
}

const composite = (ctx, r) => {
  const op = r.u8()
  r.pad(3)
  const srcId = r.u32()
  const maskId = r.u32()
  const dstId = r.u32()
  const srcX = r.i16()
  const srcY = r.i16()
  const maskX = r.i16()
  const maskY = r.i16()
  const dstX = r.i16()
  const dstY = r.i16()
  const width = r.u16()
  const height = r.u16()
  const request = compose_request(ctx, srcId, maskId, dstId)
  if (request.error !== undefined) return request.error
  const box = rect(dstX, dstY, width, height)
  const clip = clip_of(request.picture, box)
  if (clip === null) return null
  const dest = { target: request.target, box, clip, blend: blend_of(op) }
  if (op === PICT_OP.Clear) clear(ctx.state, dest)
  else draw_source(ctx, dest, request.source, request.mask === null ? null : mask_layer(ctx, request.mask), { srcX, srcY, maskX, maskY })
  mark(ctx.state, request.picture.drawable, damage_box(box, clip))
  return null
}

const fill_rectangles = (ctx, r) => {
  const op = r.u8()
  r.pad(3)
  const dstId = r.u32()
  const color = r.u32()
  const picture = ctx.res(dstId, 'picture')
  if (picture === null) return ctx.error(BAD_PICTURE, dstId)
  const target = drawable_record(ctx.state, picture)
  if (target === null) return ctx.error(BAD_DRAWABLE, picture.drawable)
  const blend = blend_of(op)
  const clip = clip_of(picture, null)
  while (r.remaining >= 8) {
    const box = rect(r.i16(), r.i16(), r.u16(), r.u16())
    if (clip === null) continue
    fill(ctx.state, target, box, color, blend, clip)
    mark(ctx.state, picture.drawable, damage_box(box, clip))
  }
  return null
}

const create_source = (ctx, pid, source) => {
  if (ctx.state.resources.has(pid)) return ctx.error(BAD_ID_CHOICE, pid)
  const picture = create_picture(ctx.state, ctx.client, pid, 0, picture_format(32).id, {})
  if (picture !== null) picture.source = source
  return null
}

const solid_fill = (ctx, r) => {
  const pid = r.u32()
  const color = { red: r.u16(), green: r.u16(), blue: r.u16(), alpha: r.u16() }
  return create_source(ctx, pid, { type: 'solid', color })
}

const gradient_source = (read) => (ctx, r) => create_source(ctx, r.u32(), read(r))

const linear_gradient = gradient_source(read_linear_gradient)
const radial_gradient = gradient_source(read_radial_gradient)
const conical_gradient = gradient_source(read_conical_gradient)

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

const bounds_of = (vertices) => {
  if (vertices.length === 0) return null
  let x = vertices[0].x
  let y = vertices[0].y
  let right = x
  let bottom = y
  for (const point of vertices) {
    x = Math.min(x, point.x)
    y = Math.min(y, point.y)
    right = Math.max(right, point.x)
    bottom = Math.max(bottom, point.y)
  }
  return { x, y, width: right - x, height: bottom - y }
}

const draw_vertices = (ctx, picture, target, vertices, op) => {
  const clip = clip_of(picture, null)
  if (clip === null) return
  paint_triangles(ctx.state, target, vertices, blend_of(op), clip)
  mark(ctx.state, picture.drawable, damage_box(bounds_of(vertices), clip))
}

const SHAPE_DRAW = {
  compose: (ctx, srcId, dstId) => compose_request(ctx, srcId, 0, dstId),
  color: (ctx, source) => source_color(ctx, source),
  vertex: (point, pixel) => ({ x: point.x, y: point.y, ...rgba_of(pixel) }),
  draw: (ctx, request, vertices, op) => draw_vertices(ctx, request.picture, request.target, vertices, op),
}

const GLYPH_DRAW = {
  source: (ctx, id) => ctx.res(id, 'picture'),
  destination: (ctx, id) => drawable_record(ctx.state, ctx.res(id, 'picture')),
  glyph: (ctx, picture, source, atlas, box, op) => {
    const target = drawable_record(ctx.state, picture)
    const atlasImage = ensure_atlas(ctx.state)?.image ?? null
    if (target === null || atlasImage === null) return
    const clip = clip_of(picture, box)
    if (clip === null) return
    const layer = source_layer(ctx, source)
    if (layer === null) return
    const blend = blend_of(op)
    if (layer.type === 'solid') {
      paint_mask(ctx.state, target, atlasImage, atlas, box, packed_color(layer.color), blend, clip)
      return
    }
    const image = layer.type === 'image' ? layer.image : gradient_image(ctx, layer.picture)
    if (image === null) return
    paint_image(ctx.state, target, image, { x: 0, y: 0, width: box.width, height: box.height }, box, blend,
      { clip, mask: atlasImage, maskSrc: atlas })
  },
  mark: (ctx, picture, box) => mark(ctx.state, picture.drawable, damage_box(box, clip_of(picture, box))),
}
