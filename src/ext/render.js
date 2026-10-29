// RENDER 0.11 — pictures, compositing, gradients and the PictFormat query.

import { RENDER, RENDER_ERROR, PICT_OP, REPEAT } from '../protocol/render.js'
import {
  PICT_FORMATS, create_picture, free_picture, picture_format, write_pict_format, write_pict_depth,
  read_picture_values, read_linear_gradient, read_radial_gradient, read_conical_gradient,
  gradient_bytes, gradient_coverage, gradient_point, gradient_sample,
} from '../server/pictures.js'
import { mark_damage } from '../server/damage.js'
import { rect, intersect_rect } from '../server/regions.js'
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
const FULL = 0xff
const FIXED = 65536
const TEXTURE_SIZE = 128
const BAND_LIMIT = 64
const MAX_TILES = 4096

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
  picture.gradientImage = null
  picture.gradientMask = null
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
  const originX = clip.xOrigin ?? 0
  const originY = clip.yOrigin ?? 0
  const rectangles = []
  for (const source of clip.rectangles) {
    const moved = rect(source.x + originX, source.y + originY, source.width, source.height)
    const piece = box === null || box === undefined ? moved : intersect_rect(box, moved)
    if (piece !== null) rectangles.push(piece)
  }
  return rectangles.length === 0 ? null : rectangles
}

const BLEND_OPS = new Map([
  [PICT_OP.Clear, 'src'],
  [PICT_OP.Src, 'src'],
  [PICT_OP.Dst, 'dst'],
  [PICT_OP.Over, 'over'],
  [PICT_OP.OverReverse, 'over'],
  [PICT_OP.In, 'in'],
  [PICT_OP.InReverse, 'over'],
  [PICT_OP.Out, 'out'],
  [PICT_OP.OutReverse, 'over'],
  [PICT_OP.Atop, 'atop'],
  [PICT_OP.AtopReverse, 'over'],
  [PICT_OP.Xor, 'xor'],
  [PICT_OP.Add, 'add'],
  [PICT_OP.Saturate, 'over'],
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

const with_alpha = (pixel, factor) => {
  const alpha = Math.max(0, Math.min(FULL, Math.round(((pixel >>> 24) & FULL) * factor)))
  return ((alpha << 24) | (pixel & 0xffffff)) >>> 0
}

const mark = (state, drawable, box) => {
  if (box === null || box === undefined) return
  const record = state.resources.get(drawable)
  const width = record?.width ?? 0
  const height = record?.height ?? 0
  const clipped = width > 0 && height > 0 ? intersect_rect(box, { x: 0, y: 0, width, height }) : box
  if (clipped === null || !(clipped.width > 0) || !(clipped.height > 0)) return
  mark_damage(state, drawable, clipped.x, clipped.y, clipped.width, clipped.height)
}

const union_box = (left, right) => {
  if (left === null) return right
  if (right === null) return left
  const x = Math.min(left.x, right.x)
  const y = Math.min(left.y, right.y)
  const rightEdge = Math.max(left.x + left.width, right.x + right.width)
  const bottom = Math.max(left.y + left.height, right.y + right.height)
  return rect(x, y, rightEdge - x, bottom - y)
}

const damage_box = (box, clip) => {
  if (box === null) return null
  if (clip === undefined || clip === null) return box
  if (!Array.isArray(clip)) return intersect_rect(box, clip)
  let out = null
  for (const piece of clip) out = union_box(out, intersect_rect(box, piece))
  return out
}

const source_layer = (ctx, picture) => {
  if (picture === null) return null
  if (picture.source !== null && picture.source !== undefined) return picture.source.type === 'solid' ? picture.source : { type: 'gradient', picture }
  const record = drawable_record(ctx.state, picture)
  if (record === null) return null
  const image = drawable_image(ctx.state, record)
  return image === null ? null : { type: 'image', image }
}

const mask_layer = (ctx, picture) => {
  const layer = source_layer(ctx, picture)
  if (layer === null) return null
  if (layer.type === 'solid') return { alpha: channel(layer.color.alpha) / FULL }
  if (layer.type === 'image') return { image: layer.image }
  return { gradient: layer.picture }
}

const source_color = (ctx, picture) => {
  const layer = source_layer(ctx, picture)
  return layer !== null && layer.type === 'solid' ? packed_color(layer.color) : 0xffffffff
}

const gradient_repeat = (picture) => picture?.values?.repeat ?? REPEAT.None

const alpha_texture = (state, alpha) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  if (!(state.backend.alphaMasks instanceof Map)) state.backend.alphaMasks = new Map()
  const key = Math.max(0, Math.min(FULL, Math.round(alpha * FULL)))
  const cached = state.backend.alphaMasks.get(key)
  if (cached !== undefined && cached.renderer === renderer) return cached.image
  const image = renderer.image(1, 1, 9)
  if (image === null || image === undefined || image instanceof Error) return null
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: 1, height: 1, stride: 1, bytes: new Uint8Array([key]) })
  state.backend.alphaMasks.set(key, { renderer, image })
  return image
}

const gradient_mask_image = (ctx, picture, box) => {
  const renderer = renderer_of(ctx.state)
  const source = picture.source
  if (renderer === null || source === null || source === undefined) return null
  const cached = picture.gradientMask
  const same = cached !== undefined && cached !== null && cached.renderer === renderer &&
    cached.box.x === box.x && cached.box.y === box.y && cached.box.width === box.width && cached.box.height === box.height
  if (same) return cached.image
  const image = renderer.image(TEXTURE_SIZE, TEXTURE_SIZE, 9)
  if (image === null || image === undefined || image instanceof Error) return null
  const bytes = gradient_coverage(source, box, TEXTURE_SIZE, TEXTURE_SIZE, gradient_repeat(picture))
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: TEXTURE_SIZE, height: TEXTURE_SIZE, stride: TEXTURE_SIZE, bytes })
  picture.gradientMask = { renderer, box: { ...box }, image }
  return image
}

const resolve_mask = (ctx, mask, box, coords) => {
  if (mask === null || mask === undefined) return null
  if (mask.alpha !== undefined) return { alpha: mask.alpha }
  if (mask.image !== undefined) {
    return { image: mask.image, rect: { x: coords.maskX, y: coords.maskY, width: box.width, height: box.height } }
  }
  if (mask.gradient !== undefined) {
    const image = gradient_mask_image(ctx, mask.gradient, box)
    return image === null ? null : { image, rect: { x: 0, y: 0, width: TEXTURE_SIZE, height: TEXTURE_SIZE } }
  }
  return null
}

const mask_opts = (dest, mask, linear = false) => {
  if (mask === null) return linear ? { clip: dest.clip, filter: 'linear' } : { clip: dest.clip }
  const filter = mask.constant === true ? 'linear' : (linear ? 'linear' : 'nearest')
  return { clip: dest.clip, filter, mask: mask.image, maskSrc: mask.rect }
}

const constant_mask = (state, mask) => {
  if (mask === null) return null
  if (mask.alpha !== undefined) return { image: alpha_texture(state, mask.alpha), rect: { x: 0, y: 0, width: 1, height: 1 }, constant: true }
  return mask
}


const gradient_texture = (ctx, picture, box) => {
  const renderer = renderer_of(ctx.state)
  const source = picture.source
  if (renderer === null || source === null || source === undefined) return null
  const point = gradient_point(source)
  let radius = Math.max(point.radius ?? 1, 0.5)
  for (const corner of [{ x: box.x, y: box.y }, { x: box.x + box.width, y: box.y }, { x: box.x, y: box.y + box.height }, { x: box.x + box.width, y: box.y + box.height }]) {
    radius = Math.max(radius, Math.hypot(corner.x - point.x, corner.y - point.y))
  }
  const cached = picture.gradientImage
  if (cached !== undefined && cached !== null && cached.renderer === renderer && cached.type === source.type && cached.radius >= radius) return cached
  const region = { x: point.x - radius, y: point.y - radius, width: radius * 2, height: radius * 2 }
  const image = renderer.image(TEXTURE_SIZE, TEXTURE_SIZE)
  if (image === null || image === undefined || image instanceof Error) return null
  const bytes = gradient_bytes(source, region, TEXTURE_SIZE, TEXTURE_SIZE, gradient_repeat(picture))
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: TEXTURE_SIZE, height: TEXTURE_SIZE, stride: TEXTURE_SIZE * 4, bytes })
  picture.gradientImage = { renderer, type: source.type, radius, image, point }
  return picture.gradientImage
}

const draw_gradient_texture = (ctx, dest, picture, mask) => {
  const cache = gradient_texture(ctx, picture, dest.box)
  if (cache === null) return
  const scale = TEXTURE_SIZE / (cache.radius * 2)
  const box = dest.box
  const src = {
    x: (box.x - (cache.point.x - cache.radius)) * scale,
    y: (box.y - (cache.point.y - cache.radius)) * scale,
    width: box.width * scale,
    height: box.height * scale,
  }
  paint_image(ctx.state, dest.target, cache.image, src, box, dest.blend, mask_opts(dest, mask, true))
}

const linear_function = (source) => {
  const p1 = { x: source.p1.x / FIXED, y: source.p1.y / FIXED }
  const p2 = { x: source.p2.x / FIXED, y: source.p2.y / FIXED }
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  const length = dx * dx + dy * dy
  return (x, y) => (length === 0 ? 0 : ((x - p1.x) * dx + (y - p1.y) * dy) / length)
}

const breakpoints = (source, minT, maxT, repeat) => {
  const stops = (source.stops ?? []).map((stop) => stop.x / FIXED)
  const values = new Set([minT, maxT])
  const push = (value) => {
    if (value > minT && value < maxT) values.add(value)
  }
  if (repeat === REPEAT.Normal) {
    for (let k = Math.ceil(minT); k <= Math.floor(maxT); k++) push(k)
    for (let k = Math.floor(minT) - 1; k <= Math.ceil(maxT); k++) for (const stop of stops) push(k + stop)
  } else if (repeat === REPEAT.Reflect) {
    for (let k = Math.ceil(minT); k <= Math.floor(maxT); k++) push(k)
    for (let k = Math.floor(minT / 2) * 2 - 2; k <= maxT + 2; k += 2) {
      for (const stop of stops) {
        push(k + stop)
        push(k + 2 - stop)
      }
    }
  } else {
    push(0)
    push(1)
    for (const stop of stops) push(stop)
  }
  return [...values].sort((left, right) => left - right)
}

const clip_polygon = (polygon, value) => {
  const out = []
  for (let index = 0; index < polygon.length; index++) {
    const a = polygon[index]
    const b = polygon[(index + 1) % polygon.length]
    const fa = value(a)
    const fb = value(b)
    const insideA = fa >= 0
    const insideB = fb >= 0
    if (insideA) out.push(a)
    if (insideA !== insideB) {
      const t = fa / (fa - fb)
      out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
    }
  }
  return out
}

const band_mapper = (repeat, mid) => {
  if (repeat === REPEAT.Normal) {
    const base = Math.floor(mid)
    return (t) => t - base
  }
  if (repeat === REPEAT.Reflect) {
    const phase = ((mid % 2) + 2) % 2
    if (phase <= 1) {
      const base = mid - phase
      return (t) => t - base
    }
    return (t) => mid + (2 - phase) - t
  }
  return (t) => t
}

const gradient_vertex = (point, color) => ({
  x: point.x,
  y: point.y,
  r: color.red / 0xffff,
  g: color.green / 0xffff,
  b: color.blue / 0xffff,
  a: color.alpha / 0xffff,
})

const draw_linear_bands = (ctx, dest, picture, alphaScale) => {
  const source = picture.source
  const stops = source.stops ?? []
  if (stops.length === 0) return true
  const value = linear_function(source)
  const box = dest.box
  const corners = [
    { x: box.x, y: box.y },
    { x: box.x + box.width, y: box.y },
    { x: box.x + box.width, y: box.y + box.height },
    { x: box.x, y: box.y + box.height },
  ]
  const values = corners.map((corner) => value(corner.x, corner.y))
  const minT = Math.min(...values)
  const maxT = Math.max(...values)
  const repeat = gradient_repeat(picture)
  const breaks = breakpoints(source, minT, maxT, repeat)
  if (breaks.length > BAND_LIMIT + 1) return false
  for (let index = 0; index + 1 < breaks.length; index++) {
    const lower = breaks[index]
    const upper = breaks[index + 1]
    if (!(upper > lower)) continue
    let band = clip_polygon(corners, (point) => value(point.x, point.y) - lower)
    band = clip_polygon(band, (point) => upper - value(point.x, point.y))
    if (band.length < 3) continue
    const map = band_mapper(repeat, (lower + upper) / 2)
    const shade = (point) => {
      const mapped = Math.max(0, Math.min(1, map(value(point.x, point.y))))
      const color = gradient_sample(stops, mapped)
      return alphaScale === 1 ? color : { ...color, alpha: Math.round(color.alpha * alphaScale) }
    }
    const vertices = []
    for (let corner = 1; corner + 1 < band.length; corner++) {
      vertices.push(
        gradient_vertex(band[0], shade(band[0])),
        gradient_vertex(band[corner], shade(band[corner])),
        gradient_vertex(band[corner + 1], shade(band[corner + 1])),
      )
    }
    paint_triangles(ctx.state, dest.target, vertices, dest.blend, dest.clip)
  }
  return true
}

const draw_gradient = (ctx, dest, picture, mask) => {
  const constant = constant_mask(ctx.state, mask)
  if (constant === null && picture.source?.type === 'linear' && draw_linear_bands(ctx, dest, picture, 1)) return
  draw_gradient_texture(ctx, dest, picture, constant)
}

const mod = (value, size) => ((value % size) + size) % size

const axis_segments = (start, size, length, repeat) => {
  const segments = []
  if (!(size > 0) || !(length > 0)) return segments
  if (repeat === REPEAT.Normal) {
    let offset = 0
    let cursor = mod(start, size)
    while (offset < length) {
      const run = Math.min(size - cursor, length - offset)
      segments.push({ offset, src: cursor, width: run })
      offset += run
      cursor = 0
    }
    return segments
  }
  let offset = 0
  let phase = mod(start, size * 2)
  while (offset < length) {
    if (phase < size) {
      const run = Math.min(size - phase, length - offset)
      segments.push({ offset, src: phase, width: run })
      offset += run
      phase += run
    } else {
      const run = Math.min(size * 2 - phase, length - offset)
      const local = Math.min(size * 2 - phase, size - 1)
      segments.push({ offset, src: local + 1, width: -run })
      offset += run
      phase += run
      if (phase >= size * 2) phase = 0
    }
  }
  return segments
}

const repeat_image = (ctx, dest, layer, coords, repeat, mask) => {
  const image = layer.image
  const box = dest.box
  const opts = mask_opts(dest, mask)
  if (repeat === REPEAT.Pad) {
    paint_image(ctx.state, dest.target, image, { x: coords.srcX, y: coords.srcY, width: box.width, height: box.height }, box, dest.blend, opts)
    return
  }
  if (repeat !== REPEAT.Normal && repeat !== REPEAT.Reflect) {
    const valid = intersect_rect(box, { x: box.x - coords.srcX, y: box.y - coords.srcY, width: image.width, height: image.height })
    if (valid === null) return
    const src = {
      x: coords.srcX + (valid.x - box.x),
      y: coords.srcY + (valid.y - box.y),
      width: valid.width,
      height: valid.height,
    }
    paint_image(ctx.state, dest.target, image, src, valid, dest.blend, opts)
    return
  }
  const columns = axis_segments(coords.srcX, image.width, box.width, repeat)
  const rows = axis_segments(coords.srcY, image.height, box.height, repeat)
  if (columns.length * rows.length > MAX_TILES) {
    paint_image(ctx.state, dest.target, image, { x: coords.srcX, y: coords.srcY, width: box.width, height: box.height }, box, dest.blend, opts)
    return
  }
  for (const row of rows) {
    for (const column of columns) {
      const src = { x: column.src, y: row.src, width: column.width, height: row.width }
      const dst = { x: box.x + column.offset, y: box.y + row.offset, width: Math.abs(column.width), height: Math.abs(row.width) }
      paint_image(ctx.state, dest.target, image, src, dst, dest.blend, opts)
    }
  }
}

const scratch_image = (ctx, picture, width, height) => {
  const renderer = renderer_of(ctx.state)
  if (renderer === null) return null
  const cached = picture.clipScratch
  if (cached !== undefined && cached !== null && cached.renderer === renderer && cached.image.width === width && cached.image.height === height) return cached.image
  const image = renderer.image(width, height)
  if (image === null || image === undefined || image instanceof Error) return null
  picture.clipScratch = { renderer, image }
  return image
}

const draw_image_clipped = (ctx, dest, layer, coords, clipMask) => {
  const box = dest.box
  if (clipMask.image === undefined) {
    repeat_image(ctx, dest, layer, coords, REPEAT.None, constant_mask(ctx.state, { alpha: clipMask.alpha ?? 1 }))
    return
  }
  const originX = clipMask.originX ?? 0
  const originY = clipMask.originY ?? 0
  const target = dest.target
  const scratch = scratch_image(ctx, dest.picture, target.width, target.height)
  if (scratch === null) return
  const shifted = { x: box.x - originX, y: box.y - originY, width: box.width, height: box.height }
  paint_image(ctx.state, scratch, layer.image, { x: coords.srcX, y: coords.srcY, width: box.width, height: box.height }, shifted, 'src')
  paint_image(ctx.state, target, scratch, shifted, box, dest.blend, mask_opts(dest, clipMask))
}

const draw_image = (ctx, dest, picture, layer, mask, coords, clipMask) => {
  if (clipMask !== null) {
    draw_image_clipped(ctx, dest, layer, coords, clipMask)
    return
  }
  repeat_image(ctx, dest, layer, coords, picture.values.repeat ?? REPEAT.None, constant_mask(ctx.state, mask))
}

const draw_solid = (ctx, dest, layer, mask, clipMask) => {
  let pixel = packed_color(layer.color)
  if (mask !== null && mask.alpha !== undefined) pixel = with_alpha(pixel, mask.alpha)
  if (clipMask !== null) {
    if (clipMask.alpha !== undefined) pixel = with_alpha(pixel, clipMask.alpha)
    if (clipMask.image !== undefined) {
      paint_mask(ctx.state, dest.target, clipMask.image, clipMask.rect, dest.box, pixel, dest.blend, dest.clip)
      return
    }
  }
  if (mask !== null && mask.image !== undefined) {
    paint_mask(ctx.state, dest.target, mask.image, mask.rect, dest.box, pixel, dest.blend, dest.clip)
    return
  }
  fill(ctx.state, dest.target, dest.box, pixel, dest.blend, dest.clip)
}

const clip_mask_of = (ctx, picture, box) => {
  const id = picture?.values?.clipMask ?? 0
  if (id === 0) return null
  const maskPicture = ctx.state.resources.get(id)
  if (maskPicture === undefined || maskPicture.type !== 'picture') return null
  const layer = mask_layer(ctx, maskPicture)
  if (layer === null) return null
  const originX = picture.values.clipXOrigin ?? 0
  const originY = picture.values.clipYOrigin ?? 0
  if (layer.alpha !== undefined) return { alpha: layer.alpha, originX, originY }
  if (layer.image !== undefined) {
    return {
      image: layer.image, constant: false, originX, originY,
      rect: { x: box.x - originX, y: box.y - originY, width: box.width, height: box.height },
    }
  }
  if (layer.gradient !== undefined) {
    const image = gradient_mask_image(ctx, layer.gradient, box)
    return image === null ? null : { image, constant: false, originX, originY, rect: { x: 0, y: 0, width: TEXTURE_SIZE, height: TEXTURE_SIZE } }
  }
  return null
}

const draw_source = (ctx, dest, source, mask, coords) => {
  if (dest.blend === 'dst') return
  const layer = source_layer(ctx, source)
  if (layer === null) return
  const explicit = resolve_mask(ctx, mask, dest.box, coords)
  const clipMask = clip_mask_of(ctx, dest.picture, dest.box)
  if (layer.type === 'solid') {
    draw_solid(ctx, dest, layer, explicit, clipMask)
    return
  }
  if (layer.type === 'gradient') {
    draw_gradient(ctx, dest, layer.picture, clipMask ?? explicit)
    return
  }
  draw_image(ctx, dest, source, layer, explicit, coords, clipMask)
}

const clear = (state, dest) => {
  const renderer = renderer_of(state)
  const target = drawable_image(state, dest.target)
  if (renderer === null || target === null) return
  const clips = dest.clip === undefined || dest.clip === null ? [null] : Array.isArray(dest.clip) ? dest.clip : [dest.clip]
  for (const clip of clips) {
    const op = {
      kind: 'fill', target, x: dest.box.x, y: dest.box.y, width: dest.box.width, height: dest.box.height,
      color: { r: 0, g: 0, b: 0, a: 0 }, op: 'src',
    }
    renderer.queue(clip === null ? op : { ...op, clip })
  }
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

const component_alpha = (picture) => (picture?.values?.componentAlpha ?? 0) !== 0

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
  if (component_alpha(request.source)) return ctx.error(RENDER_ERROR.BadPictOp, op)
  const box = rect(dstX, dstY, width, height)
  const clip = clip_of(request.picture, box)
  if (clip === null) return null
  const dest = { target: request.target, box, clip, blend: blend_of(op), picture: request.picture }
  if (blend_of(op) === 'dst') return null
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
    if (clip === null || blend === 'dst') continue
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
  if (blend_of(op) === 'dst') return
  const clip = clip_of(picture, null)
  if (clip === null) return
  paint_triangles(ctx.state, target, vertices, blend_of(op), clip)
  mark(ctx.state, picture.drawable, damage_box(bounds_of(vertices), clip))
}

const SHAPE_DRAW = {
  compose: (ctx, srcId, dstId) => {
    const request = compose_request(ctx, srcId, 0, dstId)
    if (request.error !== undefined) return request
    if (component_alpha(request.source)) return { error: ctx.error(RENDER_ERROR.BadPictOp, 0) }
    return request
  },
  color: (ctx, source) => source_color(ctx, source),
  vertex: (point, pixel) => ({ x: point.x, y: point.y, ...rgba_of(pixel) }),
  draw: (ctx, request, vertices, op) => draw_vertices(ctx, request.picture, request.target, vertices, op),
}

const GLYPH_DRAW = {
  source: (ctx, id) => ctx.res(id, 'picture'),
  destination: (ctx, id) => drawable_record(ctx.state, ctx.res(id, 'picture')),
  glyph: (ctx, picture, source, atlas, box, op) => {
    if (blend_of(op) === 'dst') return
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
    if (layer.type === 'gradient') {
      const cache = gradient_texture(ctx, layer.picture, box)
      if (cache === null) return
      const scale = TEXTURE_SIZE / (cache.radius * 2)
      const src = {
        x: (box.x - (cache.point.x - cache.radius)) * scale,
        y: (box.y - (cache.point.y - cache.radius)) * scale,
        width: box.width * scale,
        height: box.height * scale,
      }
      paint_image(ctx.state, target, cache.image, src, box, blend, { clip, mask: atlasImage, maskSrc: atlas })
      return
    }
    paint_image(ctx.state, target, layer.image, { x: box.x, y: box.y, width: box.width, height: box.height }, box, blend,
      { clip, mask: atlasImage, maskSrc: atlas })
  },
  mark: (ctx, picture, box) => mark(ctx.state, picture.drawable, damage_box(box, clip_of(picture, box))),
}
