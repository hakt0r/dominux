import { PICT_OP, RENDER_ERROR } from '../protocol/render.js'
import { gradient_coverage } from '../server/pictures.js'
import { mark_damage } from '../server/damage.js'
import { rect, intersect_rect } from '../server/regions.js'
import {
  fill, image as paint_image, mask as paint_mask, triangles as paint_triangles, renderer_of,
} from '../server/render_ops.js'
import { drawable_image } from '../server/drawables.js'
import { ensure_atlas } from '../backend/glyphs.js'
import { gradient_repeat, draw_linear_bands, gradient_texture } from './render-gradient.js'
import { draw_image, mask_opts, constant_mask } from './render-image.js'

const FULL = 0xff
const TEXTURE_SIZE = 128
export const BAD_DRAWABLE = 9
export const BAD_PICTURE = RENDER_ERROR.BadPicture

export const drawable_record = (state, picture) => {
  if (picture === null || picture.drawable === 0) return null
  const record = state.resources.get(picture.drawable)
  return record !== undefined && (record.type === 'window' || record.type === 'pixmap') ? record : null
}

export const clip_of = (picture, box) => {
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
  [PICT_OP.Clear, 'clear'],
  [PICT_OP.Src, 'src'],
  [PICT_OP.Dst, 'dst'],
  [PICT_OP.Over, 'over'],
  [PICT_OP.OverReverse, 'over_reverse'],
  [PICT_OP.In, 'in'],
  [PICT_OP.InReverse, 'in_reverse'],
  [PICT_OP.Out, 'out'],
  [PICT_OP.OutReverse, 'out_reverse'],
  [PICT_OP.Atop, 'atop'],
  [PICT_OP.AtopReverse, 'atop_reverse'],
  [PICT_OP.Xor, 'xor'],
  [PICT_OP.Add, 'add'],
])

// Saturate differs from Over only inside a translucent destination, which a compositor
// never produces; clients that ask for it get the Over result instead of a broken pipeline.
const SATURATE_AS_OVER = 'over'

export const blend_of = (op) => BLEND_OPS.get(op) ?? SATURATE_AS_OVER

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

export const mark = (state, drawable, box) => {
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

export const damage_box = (box, clip) => {
  if (box === null) return null
  if (clip === undefined || clip === null) return box
  if (!Array.isArray(clip)) return intersect_rect(box, clip)
  let out = null
  for (const piece of clip) out = union_box(out, intersect_rect(box, piece))
  return out
}

const source_layer = (ctx, picture) => {
  if (picture === null) return null
  if (picture.source !== null && picture.source !== undefined) {
    return picture.source.type === 'solid' ? picture.source : { type: 'gradient', picture }
  }
  const record = drawable_record(ctx.state, picture)
  if (record === null) return null
  const image = drawable_image(ctx.state, record)
  return image === null ? null : { type: 'image', image }
}

export const mask_layer = (ctx, picture) => {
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

const gradient_mask_image = (ctx, picture, box) => {
  const renderer = renderer_of(ctx.state)
  const source = picture.source
  if (renderer === null || source === null || source === undefined) return null
  const cached = picture.gradientMask
  const same = cached !== undefined && cached !== null && cached.renderer === renderer &&
    cached.box.x === box.x && cached.box.y === box.y && cached.box.width === box.width &&
    cached.box.height === box.height
  if (same) return cached.image
  const image = renderer.image(TEXTURE_SIZE, TEXTURE_SIZE, 9)
  if (image === null || image === undefined || image instanceof Error) return null
  const bytes = gradient_coverage(source, box, TEXTURE_SIZE, TEXTURE_SIZE, gradient_repeat(picture))
  renderer.queue({
    kind: 'upload', image, x: 0, y: 0, width: TEXTURE_SIZE, height: TEXTURE_SIZE, stride: TEXTURE_SIZE, bytes,
  })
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

const draw_gradient = (ctx, dest, picture, mask) => {
  const constant = constant_mask(ctx.state, mask)
  if (constant === null && picture.source?.type === 'linear' && draw_linear_bands(ctx, dest, picture, 1)) return
  draw_gradient_texture(ctx, dest, picture, constant)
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
    return image === null ? null : {
      image, constant: false, originX, originY, rect: { x: 0, y: 0, width: TEXTURE_SIZE, height: TEXTURE_SIZE },
    }
  }
  return null
}

export const draw_source = (ctx, dest, source, mask, coords) => {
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

export const clear = (state, dest) => {
  const renderer = renderer_of(state)
  const target = drawable_image(state, dest.target)
  if (renderer === null || target === null) return
  const empty = dest.clip === undefined || dest.clip === null
  const clips = empty ? [null] : Array.isArray(dest.clip) ? dest.clip : [dest.clip]
  for (const clip of clips) {
    const op = {
      kind: 'fill', target, x: dest.box.x, y: dest.box.y, width: dest.box.width, height: dest.box.height,
      color: { r: 0, g: 0, b: 0, a: 0 }, op: 'src',
    }
    renderer.queue(clip === null ? op : { ...op, clip })
  }
}

export const compose_request = (ctx, srcId, maskId, dstId) => {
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

export const component_alpha = (picture) => (picture?.values?.componentAlpha ?? 0) !== 0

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

export const SHAPE_DRAW = {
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

export const GLYPH_DRAW = {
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
    const src = { x: box.x, y: box.y, width: box.width, height: box.height }
    paint_image(ctx.state, target, layer.image, src, box, blend, { clip, mask: atlasImage, maskSrc: atlas })
  },
  mark: (ctx, picture, box) => mark(ctx.state, picture.drawable, damage_box(box, clip_of(picture, box))),
}
