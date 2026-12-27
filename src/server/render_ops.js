// render_ops — the single bridge from protocol drawing to renderer operations.
// Nothing here flushes; the tick owns that.

import { reply } from 'rt:x11/server/protocol/replies.js'
import { GLYPH_WIDTH, GLYPH_HEIGHT, glyph_rows } from '../backend/font8x8.js'
import { FILL_TILE_LIMIT, drawable_image, tile_pixmap } from './drawables.js'
import { bitmap_copy, bitmap_fill, is_bitmap } from 'rt:x11/server/bitmap.js'
import { install_software } from '../backend/vk/software.js'

const FULL = 255
const ATLAS_FIRST = 32
const ATLAS_LAST = 126
const ATLAS_COLUMNS = 16
const ARC_STEP = Math.PI / 36
const FILL_TILED = 1
const the_error = (error) => error

export const renderer_of = (state) => {
  const renderer = state.backend?.renderer
  if (renderer !== undefined && renderer !== null) return renderer
  if (state.backend?.headless === true) return install_software(state)
  return null
}

export const to_color = (pixel) => {
  const value = pixel ?? 0
  const alpha = (value >>> 24) & 0xff
  const channel = (shift) => ((value >>> shift) & 0xff) / FULL
  return { r: channel(16), g: channel(8), b: channel(0), a: alpha === 0 ? 1 : alpha / FULL }
}

const to_packed_color = (pixel) => {
  const value = (pixel ?? 0) >>> 0
  const channel = (shift) => ((value >>> shift) & 0xff) / FULL
  return { r: channel(16), g: channel(8), b: channel(0), a: channel(24) }
}
const target_of = (state, value) => {
  if (value === null || value === undefined) return null
  if (value.handle !== undefined || value.pixels !== undefined) return value
  return drawable_image(state, value)
}

const valid = (box) => box !== null && box !== undefined && box.width > 0 && box.height > 0

const overlap = (left, right) => {
  const x = Math.max(left.x, right.x)
  const y = Math.max(left.y, right.y)
  const right_edge = Math.min(left.x + left.width, right.x + right.width)
  const bottom = Math.min(left.y + left.height, right.y + right.height)
  return right_edge > x && bottom > y ? { x, y, width: right_edge - x, height: bottom - y } : null
}

const merge_pair = (left, right) => {
  if (left.x === right.x && left.width === right.width) {
    if (left.y + left.height === right.y) return { x: left.x, y: left.y, width: left.width, height: left.height + right.height }
    if (right.y + right.height === left.y) return { x: left.x, y: right.y, width: left.width, height: left.height + right.height }
  }
  if (left.y === right.y && left.height === right.height) {
    if (left.x + left.width === right.x) return { x: left.x, y: left.y, width: left.width + right.width, height: left.height }
    if (right.x + right.width === left.x) return { x: right.x, y: left.y, width: left.width + right.width, height: left.height }
  }
  return null
}

export const merge_rects = (rectangles) => {
  const merged = rectangles.filter(valid).map((box) => ({ ...box }))
  for (let changed = true; changed; ) {
    changed = false
    for (let first = 0; first < merged.length && !changed; first++) {
      for (let second = first + 1; second < merged.length && !changed; second++) {
        const combined = merge_pair(merged[first], merged[second])
        if (combined === null) continue
        merged.splice(second, 1)
        merged[first] = combined
        changed = true
      }
    }
  }
  return merged
}

const vertex_box = (vertices) => {
  if (vertices.length === 0) return null
  let x = vertices[0].x
  let y = vertices[0].y
  let right = x
  let bottom = y
  for (const vertex of vertices) {
    x = Math.min(x, vertex.x)
    y = Math.min(y, vertex.y)
    right = Math.max(right, vertex.x)
    bottom = Math.max(bottom, vertex.y)
  }
  return { x, y, width: right - x, height: bottom - y }
}

const op_bounds = (op) => {
  if (op.kind === 'fill') return { x: op.x, y: op.y, width: op.width, height: op.height }
  if (op.kind === 'image' || op.kind === 'mask' || op.kind === 'copy') return op.dst ?? null
  if (op.kind === 'triangles') return vertex_box(op.vertices ?? [])
  return null
}

const queue_clipped = (renderer, op) => {
  const clips = op.clip === undefined || op.clip === null ? [null] : Array.isArray(op.clip) ? merge_rects(op.clip) : [op.clip]
  for (const clip of clips) {
    if (clip === null) {
      renderer.queue(op)
      continue
    }
    const bounds = op_bounds(op)
    const box = bounds === null ? clip : overlap(bounds, clip)
    if (box === null) continue
    renderer.queue({ ...op, clip: box })
  }
}

const submit = (state, build) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const queued = build(renderer)
  if (queued === null) return null
  queue_clipped(renderer, queued)
  return queued.target
}

// A window only earns its own pixels once something has drawn into them; until
// then the compositor must leave whatever is behind it visible instead of a
// freshly allocated (black, or background-coloured) image.
const painted = (record) => {
  if (record !== null && record !== undefined && record.type === 'window') record.painted = true
}

// A depth-1 pixmap stores one bit per pixel; the renderer's colour model would
// otherwise bake a core foreground of 1 into a nearly-black RGBA texel and a
// Render A1 fill into transparent black, losing which pixels are set.
const bitmap_color = (record, pixel) => (is_bitmap(record) ? (pixel === 0 ? 0xff000000 : 0xffffffff) : pixel)

const shadow_fill = (record, rect, pixel, op, clip) => {
  if (is_bitmap(record) && op !== 'dst') bitmap_fill(record, rect, pixel !== 0, clip)
}

export const fill = (state, record, rect, pixel, op = 'src', clip, options = {}) =>
  submit(state, (renderer) => {
    const target = target_of(state, record)
    if (target === null) return null
    painted(record)
    shadow_fill(record, rect, pixel, op, clip)
    const color = options.packed === true ? to_packed_color(pixel) : to_color(bitmap_color(record, pixel))
    return {
      kind: 'fill', target, x: rect.x, y: rect.y, width: rect.width, height: rect.height, color, op, clip,
    }
  })

export const image = (state, target, source, srcRect, dstRect, op = 'over', opts = {}) =>
  submit(state, (renderer) => {
    const destination = target_of(state, target)
    const origin = target_of(state, source)
    if (destination === null || origin === null) return null
    painted(target)
    return { kind: 'image', target: destination, image: origin, src: srcRect, dst: dstRect, op, filter: 'nearest', ...opts }
  })

export const mask = (state, target, maskImage, maskRect, dstRect, pixel, op = 'over', clip, options = {}) =>
  submit(state, (renderer) => {
    const destination = target_of(state, target)
    const source = target_of(state, maskImage)
    if (destination === null || source === null) return null
    painted(target)
    const color = options.packed === true ? to_packed_color(pixel) : to_color(pixel)
    return { kind: 'mask', target: destination, mask: source, maskSrc: maskRect, dst: dstRect, color, op, clip }
  })

export const triangles = (state, target, vertices, op = 'over', clip, pixel = 0) =>
  submit(state, (renderer) => {
    const destination = target_of(state, target)
    if (destination === null) return null
    painted(target)
    return { kind: 'triangles', target: destination, vertices, color: to_color(pixel), op, clip }
  })

const shadow_copy = (target, source, srcRect, dstRect) => {
  if (is_bitmap(target) && is_bitmap(source)) bitmap_copy(target, source, srcRect, dstRect)
}

export const copy = (state, target, source, srcRect, dstRect) =>
  submit(state, (renderer) => {
    const destination = target_of(state, target)
    const origin = target_of(state, source)
    if (destination === null || origin === null) return null
    painted(target)
    shadow_copy(target, source, srcRect, dstRect)
    return { kind: 'copy', target: destination, image: origin, src: srcRect, dst: dstRect, op: 'src' }
  })

const atlas_cell = (code) => {
  const index = Math.min(Math.max(code, ATLAS_FIRST), ATLAS_LAST) - ATLAS_FIRST
  return { x: (index % ATLAS_COLUMNS) * GLYPH_WIDTH, y: Math.floor(index / ATLAS_COLUMNS) * GLYPH_HEIGHT }
}
const atlas_bytes = (width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let code = ATLAS_FIRST; code <= ATLAS_LAST; code++) {
    const cell = atlas_cell(code)
    const rows = glyph_rows(code)
    for (let y = 0; y < GLYPH_HEIGHT; y++) {
      for (let x = 0; x < GLYPH_WIDTH; x++) {
        const offset = ((cell.y + y) * width + cell.x + x) * 4
        bytes[offset] = 0xff
        bytes[offset + 1] = 0xff
        bytes[offset + 2] = 0xff
        bytes[offset + 3] = (rows[y] & (0x80 >> x)) !== 0 ? 0xff : 0
      }
    }
  }
  return bytes
}
export const ensure_mask_font = (state) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const cached = state.backend.fontAtlas
  if (cached !== undefined && cached.renderer === renderer) return cached.image
  const width = ATLAS_COLUMNS * GLYPH_WIDTH
  const height = Math.ceil((ATLAS_LAST - ATLAS_FIRST + 1) / ATLAS_COLUMNS) * GLYPH_HEIGHT
  const atlas = renderer.image(width, height)
  if (atlas === null || atlas === undefined || atlas instanceof Error) return null
  renderer.queue({ kind: 'upload', image: atlas, x: 0, y: 0, width, height, stride: width * 4, bytes: atlas_bytes(width, height) })
  state.backend.fontAtlas = { renderer, image: atlas }
  return atlas
}
const foreground = (gc) => (gc?.values ?? gc)?.foreground ?? 0
const line_width = (gc) => Math.max(1, Math.round((gc?.values ?? gc)?.lineWidth ?? 0))

const paint_glyph = (state, drawable, atlas, gc, x, y, code) => {
  const cell = atlas_cell(code)
  mask(state, drawable, atlas, { x: cell.x, y: cell.y, width: GLYPH_WIDTH, height: GLYPH_HEIGHT },
    { x, y, width: GLYPH_WIDTH, height: GLYPH_HEIGHT }, foreground(gc))
}
export const paint_text8 = (state, drawable, gc, x, y, bytes) => {
  const atlas = ensure_mask_font(state)
  if (atlas === null) return
  let pen = x
  for (const code of bytes) {
    paint_glyph(state, drawable, atlas, gc, pen, y, code)
    pen += GLYPH_WIDTH
  }
}
export const paint_text16 = (state, drawable, gc, x, y, bytes) => {
  const atlas = ensure_mask_font(state)
  if (atlas === null) return
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let pen = x
  for (let index = 0; index + 1 < bytes.length; index += 2) {
    paint_glyph(state, drawable, atlas, gc, pen, y, view.getUint16(index, true))
    pen += GLYPH_WIDTH
  }
}
export const paint_points = (state, drawable, gc, points) => {
  const pixel = foreground(gc)
  for (const point of points) fill(state, drawable, { x: point.x, y: point.y, width: 1, height: 1 }, pixel)
}
const gc_values = (gc) => gc?.values ?? gc
const tile_of = (state, gc) => {
  const id = gc_values(gc)?.tile
  if (!(id > 0)) return null
  const pixmap = state.resources.get(id)
  return pixmap !== null && pixmap !== undefined && pixmap.type === 'pixmap' ? pixmap : null
}
const tiled_fill = (state, drawable, gc, rect) => {
  const pixmap = tile_of(state, gc)
  if (pixmap === null) return
  const values = gc_values(gc)
  const origin = { x: values.tileStippleXOrigin ?? 0, y: values.tileStippleYOrigin ?? 0 }
  tile_pixmap(state, drawable, pixmap, rect, 'src', rect, FILL_TILE_LIMIT, origin)
}
const filled_rect = (state, drawable, gc, rect) => {
  if (gc_values(gc)?.fillStyle === FILL_TILED) return tiled_fill(state, drawable, gc, rect)
  fill(state, drawable, rect, foreground(gc))
}
export const paint_rects = (state, drawable, gc, rectangles, filled = true) => {
  const pixel = foreground(gc)
  const width = line_width(gc)
  for (const rect of rectangles) {
    if (filled) {
      filled_rect(state, drawable, gc, rect)
      continue
    }
    const edges = [
      { x: rect.x, y: rect.y, width: rect.width, height: width },
      { x: rect.x, y: rect.y + rect.height - width, width: rect.width, height: width },
      { x: rect.x, y: rect.y, width, height: rect.height },
      { x: rect.x + rect.width - width, y: rect.y, width, height: rect.height },
    ]
    for (const edge of edges) fill(state, drawable, edge, pixel)
  }
}
const segment = (state, drawable, a, b, width, pixel) => {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = Math.hypot(dx, dy) || 1
  const nx = (-dy / length) * (width / 2)
  const ny = (dx / length) * (width / 2)
  const ax = a.x + 0.5
  const ay = a.y + 0.5
  const bx = b.x + 0.5
  const by = b.y + 0.5
  const corners = [
    { x: ax + nx, y: ay + ny },
    { x: bx + nx, y: by + ny },
    { x: bx - nx, y: by - ny },
    { x: ax - nx, y: ay - ny },
  ]
  triangles(state, drawable, [corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]], 'src', null, pixel)
}
export const paint_lines = (state, drawable, gc, points, closed = false) => {
  const pixel = foreground(gc)
  const width = line_width(gc)
  for (let index = 1; index < points.length; index++) segment(state, drawable, points[index - 1], points[index], width, pixel)
  if (closed && points.length > 2) segment(state, drawable, points[points.length - 1], points[0], width, pixel)
}
const arc_points = (arc) => {
  const cx = arc.x + arc.width / 2
  const cy = arc.y + arc.height / 2
  const rx = arc.width / 2
  const ry = arc.height / 2
  const start = ((arc.angle1 / 64) * Math.PI) / 180
  const sweep = ((arc.angle2 / 64) * Math.PI) / 180
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP))
  const points = []
  for (let index = 0; index <= steps; index++) {
    const angle = start + (sweep * index) / steps
    points.push({ x: Math.round(cx + Math.cos(angle) * rx), y: Math.round(cy + Math.sin(angle) * ry) })
  }
  return { center: { x: Math.round(cx), y: Math.round(cy) }, points }
}
export const paint_arcs = (state, drawable, gc, arcs, filled = false) => {
  const pixel = foreground(gc)
  for (const arc of arcs) {
    const shape = arc_points(arc)
    if (!filled) {
      paint_lines(state, drawable, gc, shape.points)
      continue
    }
    const vertices = []
    for (let index = 1; index < shape.points.length; index++) vertices.push(shape.center, shape.points[index - 1], shape.points[index])
    triangles(state, drawable, vertices, 'src', null, pixel)
  }
}
export const paint_poly = (state, drawable, gc, points, fillRule = 0) => {
  if (points.length < 3) {
    paint_lines(state, drawable, gc, points, true)
    return
  }
  const vertices = []
  for (let index = 1; index + 1 < points.length; index++) vertices.push(points[0], points[index], points[index + 1])
  triangles(state, drawable, vertices, 'src', null, foreground(gc))
}
export const queue_readback = (state, entry) => {
  if (!Array.isArray(state.pendingReadbacks)) state.pendingReadbacks = []
  state.pendingReadbacks.push(entry)
  return null
}
const pack_bits = (pixels, width, height) => {
  const stride = Math.ceil(width / 32) * 4
  const out = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4
      if (pixels[offset] === 0 && pixels[offset + 1] === 0 && pixels[offset + 2] === 0) continue
      out[y * stride + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return out
}
const report = (error) => {
  console.error('dominux: headless compose failed:', error?.stack ?? error)
  return error
}

const compose_headless = async (state) => {
  const { compose } = await import('../backend/compositor.js')
  if (compose(state) !== true) return
  const renderer = renderer_of(state)
  if (renderer !== null) await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
}

const readback_of = async (state, renderer, entry) => {
  const drawable = drawable_image(state, entry.drawable)
  if (drawable === null) return null
  const area = { x: entry.x, y: entry.y, width: entry.width, height: entry.height }
  const pixels = await Promise.resolve(renderer.readback(drawable, area)).catch(the_error)
  return pixels instanceof Error || pixels === null || pixels === undefined ? null : pixels
}

const send_reply = (entry, pixels) => {
  const data = entry.format === 1 ? pack_bits(pixels, entry.width, entry.height) : pixels
  entry.client.out.push(reply(entry.seq, entry.depth, (w) => {
    w.u32(entry.drawable.visual ?? 0).pad(20).bytes(data)
  }, { little: entry.client.little }))
  return true
}

const invoke_sink = async (entry, pixels) =>
  entry.sink === undefined ? send_reply(entry, pixels) : (await Promise.resolve(entry.sink(pixels)).catch(the_error)) === true

const deliver_readback = async (state, renderer, entry) => {
  const pixels = renderer === null ? null : await readback_of(state, renderer, entry)
  const delivered = pixels === null ? false : await invoke_sink(entry, pixels)
  if (entry.done !== undefined) entry.done(delivered)
  return delivered
}

export const flush_readbacks = async (state) => {
  const pending = state.pendingReadbacks ?? []
  if (pending.length === 0) return 0
  state.pendingReadbacks = []
  const renderer = renderer_of(state) ?? null
  if (renderer !== null && state.backend?.headless === true) await compose_headless(state).catch(report)
  let sent = 0
  for (const entry of pending) sent += (await deliver_readback(state, renderer, entry)) === true ? 1 : 0
  return sent
}
