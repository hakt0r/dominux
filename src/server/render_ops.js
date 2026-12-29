import { GLYPH_HEIGHT, glyph_rows, GLYPH_WIDTH } from '../backend/font8x8.js'
import { drawable_image, FILL_TILE_LIMIT, mark_painted, tile_pixmap } from './drawables.js'
import { source_image } from './present-source.js'
import { bitmap_copy, bitmap_fill, is_bitmap } from 'rt:x11/server/bitmap.js'
import { install_software } from '../backend/vk/software.js'
import { the_error } from '../async.js'
import { error_reporter } from './report.js'
import { clipped_copy, gc_clip } from 'rt:x11/server/core/gc.js'
const FULL = 255, ATLAS_FIRST = 32, ATLAS_LAST = 126, ATLAS_COLUMNS = 16, ARC_STEP = Math.PI / 36, FILL_TILED = 1
const report = error_reporter('headless compose')
export const renderer_of = (state) => {
  const renderer = state.backend?.renderer
  if (renderer != null) return renderer
  return state.backend?.headless === true ? install_software(state) : null
}
const channel = (value, shift) => ((value >>> shift) & 0xff) / FULL
export const to_color = (pixel, depth) => {
  const value = pixel ?? 0
  const alpha = (value >>> 24) & 0xff
  const opacity = depth === 32 ? alpha / FULL : alpha === 0 ? 1 : alpha / FULL
  return { r: channel(value, 16), g: channel(value, 8), b: channel(value, 0), a: opacity }
}
const to_packed_color = (pixel) => {
  const value = (pixel ?? 0) >>> 0
  return { r: channel(value, 16), g: channel(value, 8), b: channel(value, 0), a: channel(value, 24) }
}
const target_of = (state, value) => {
  if (value == null) return null
  return value.handle !== undefined || value.pixels !== undefined ? value : drawable_image(state, value)
}
const valid = (box) => box != null && box.width > 0 && box.height > 0
const overlap = (left, right) => {
  const x = Math.max(left.x, right.x)
  const y = Math.max(left.y, right.y), right_edge = Math.min(left.x + left.width, right.x + right.width)
  const bottom = Math.min(left.y + left.height, right.y + right.height)
  return right_edge > x && bottom > y ? { x, y, width: right_edge - x, height: bottom - y } : null
}
const merge_pair = (left, right) => {
  if (left.x === right.x && left.width === right.width) {
    if (left.y + left.height === right.y) {
      return { x: left.x, y: left.y, width: left.width, height: left.height + right.height }
    }
    if (right.y + right.height === left.y) {
      return { x: left.x, y: right.y, width: left.width, height: left.height + right.height }
    }
  }
  if (left.y === right.y && left.height === right.height) {
    if (left.x + left.width === right.x) {
      return { x: left.x, y: left.y, width: left.width + right.width, height: left.height }
    }
    if (right.x + right.width === left.x) {
      return { x: right.x, y: left.y, width: left.width + right.width, height: left.height }
    }
  }
  return null
}
export const merge_rects = (rectangles) => {
  const merged = rectangles.filter(valid).map((box) => ({ ...box }))
  for (let changed = true; changed;) {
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
  let x = vertices[0].x, y = vertices[0].y, right = x, bottom = y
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
  if (op.kind === 'triangles') return vertex_box(op.vertices ?? [])
  return op.kind === 'image' || op.kind === 'mask' || op.kind === 'copy' ? op.dst ?? null : null
}
const queue_clipped = (renderer, op) => {
  const clips = op.clip == null ? [null] : Array.isArray(op.clip) ? merge_rects(op.clip) : [op.clip]
  for (const clip of clips) {
    if (clip === null) {
      renderer.queue(op)
      continue
    }
    const bounds = op_bounds(op), box = bounds === null ? clip : overlap(bounds, clip)
    if (box !== null) renderer.queue({ ...op, clip: box })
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

const bitmap_color = (record, pixel) => (is_bitmap(record) ? (pixel === 0 ? 0xff000000 : 0xffffffff) : pixel)
const shadow_fill = (record, rect, pixel, op, clip) => {
  if (is_bitmap(record) && op !== 'dst') bitmap_fill(record, rect, pixel !== 0, clip)
}
export const fill = (state, record, rect, pixel, op = 'src', clip, options = {}) =>
  submit(state, () => {
    const target = target_of(state, record)
    if (target === null) return null
    mark_painted(record)
    shadow_fill(record, rect, pixel, op, clip)
    const color = options.packed === true
      ? to_packed_color(pixel)
      : to_color(bitmap_color(record, pixel), record?.depth)
    return { kind: 'fill', target, x: rect.x, y: rect.y, width: rect.width, height: rect.height, color, op, clip }
  })
export const image = (state, target, source, srcRect, dstRect, op = 'over', opts = {}) =>
  submit(state, () => {
    const destination = target_of(state, target), origin = target_of(state, source)
    if (destination === null || origin === null) return null
    mark_painted(target)
    return {
      kind: 'image',
      target: destination,
      image: origin,
      src: srcRect,
      dst: dstRect,
      op,
      filter: 'nearest',
      ...opts,
    }
  })
export const mask = (state, target, maskImage, maskRect, dstRect, pixel, op = 'over', clip, options = {}) =>
  submit(state, () => {
    const destination = target_of(state, target)
    const source = target_of(state, maskImage)
    if (destination === null || source === null) return null
    mark_painted(target)
    const color = options.packed === true ? to_packed_color(pixel) : to_color(pixel, target?.depth)
    return { kind: 'mask', target: destination, mask: source, maskSrc: maskRect, dst: dstRect, color, op, clip }
  })
export const triangles = (state, target, vertices, op = 'over', clip, pixel = 0) =>
  submit(state, () => {
    const destination = target_of(state, target)
    if (destination === null) return null
    mark_painted(target)
    return { kind: 'triangles', target: destination, vertices, color: to_color(pixel, target?.depth), op, clip }
  })
const shadow_copy = (target, source, srcRect, dstRect, clips) => {
  if (!is_bitmap(target) || !is_bitmap(source)) return
  if (clips === null) {
    bitmap_copy(target, source, srcRect, dstRect)
    return
  }
  for (const clip of clips) {
    const piece = overlap(dstRect, clip)
    if (piece === null) continue
    const from = {
      x: srcRect.x + (piece.x - dstRect.x), y: srcRect.y + (piece.y - dstRect.y),
      width: piece.width, height: piece.height,
    }
    bitmap_copy(target, source, from, piece)
  }
}
const extent_of = (value, image) => ({
  width: value?.width > 0 ? value.width : image.width,
  height: value?.height > 0 ? value.height : image.height,
})
export const copy = (state, target, source, srcRect, dstRect, gc = null) =>
  submit(state, () => {
    const destination = target_of(state, target), origin = target_of(state, source)
    if (destination === null || origin === null) return null
    const clipped = clipped_copy(extent_of(source, origin), extent_of(target, destination), srcRect, dstRect)
    if (clipped === null) return null
    const clips = gc === null ? null : gc_clip(state, gc, target, clipped.dst)
    if (clips !== null && clips.length === 0) return null
    mark_painted(target)
    shadow_copy(target, source, clipped.src, clipped.dst, clips)
    const op = { kind: 'copy', target: destination, image: origin, src: clipped.src, dst: clipped.dst, op: 'src' }
    if (clips !== null) op.clip = clips
    return op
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
const ensure_mask_font = (state) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const cached = state.backend.fontAtlas
  if (cached !== undefined && cached.renderer === renderer) return cached.image
  const width = ATLAS_COLUMNS * GLYPH_WIDTH
  const height = Math.ceil((ATLAS_LAST - ATLAS_FIRST + 1) / ATLAS_COLUMNS) * GLYPH_HEIGHT
  const atlas = renderer.image(width, height)
  if (atlas == null || atlas instanceof Error) return null
  renderer.queue({
    kind: 'upload',
    image: atlas,
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes: atlas_bytes(width, height),
  })
  state.backend.fontAtlas = { renderer, image: atlas }
  return atlas
}
const foreground = (gc) => (gc?.values ?? gc)?.foreground ?? 0
const line_width = (gc) => Math.max(1, Math.round((gc?.values ?? gc)?.lineWidth ?? 0))
const gc_values = (gc) => gc?.values ?? gc
const gc_active = (gc) => (gc_values(gc)?.planeMask ?? 0xffffffff) !== 0
const gc_blend = (gc, fallback = 'src') => {
  const fn = gc_values(gc)?.function
  if (fn === 0) return 'clear'
  if (fn === 5) return 'dst'
  return fallback
}
const gc_pixel = (gc, pixel) => (gc_values(gc)?.function === 15 ? 0xffffffff : pixel)
const paint_glyph = (state, drawable, atlas, gc, x, y, code, clip) => {
  const cell = atlas_cell(code)
  mask(state, drawable, atlas, { x: cell.x, y: cell.y, width: GLYPH_WIDTH, height: GLYPH_HEIGHT }, {
    x,
    y,
    width: GLYPH_WIDTH,
    height: GLYPH_HEIGHT,
  }, gc_pixel(gc, foreground(gc)), 'over', clip)
}
export const paint_text8 = (state, drawable, gc, x, y, bytes) => {
  const atlas = ensure_mask_font(state)
  if (atlas === null || !gc_active(gc)) return
  let pen = x
  for (const code of bytes) {
    const box = { x: pen, y, width: GLYPH_WIDTH, height: GLYPH_HEIGHT }
    const clip = gc_clip(state, gc, drawable, box)
    if (clip === null || clip.length > 0) paint_glyph(state, drawable, atlas, gc, pen, y, code, clip)
    pen += GLYPH_WIDTH
  }
}
export const paint_points = (state, drawable, gc, points) => {
  if (!gc_active(gc)) return
  const pixel = gc_pixel(gc, foreground(gc))
  const op = gc_blend(gc, 'src')
  for (const point of points) {
    const box = { x: point.x, y: point.y, width: 1, height: 1 }
    fill(state, drawable, box, pixel, op, gc_clip(state, gc, drawable, box))
  }
}
const tile_of = (state, gc) => {
  const id = gc_values(gc)?.tile
  if (!(id > 0)) return null
  const pixmap = state.resources.get(id)
  return pixmap != null && pixmap.type === 'pixmap' ? pixmap : null
}
const tiled_fill = (state, drawable, gc, rect, clip) => {
  const pixmap = tile_of(state, gc)
  if (pixmap === null) return
  const values = gc_values(gc), origin = { x: values.tileStippleXOrigin ?? 0, y: values.tileStippleYOrigin ?? 0 }
  tile_pixmap(state, drawable, pixmap, rect, gc_blend(gc, 'src'), clip ?? rect, FILL_TILE_LIMIT, origin)
}
export const paint_rects = (state, drawable, gc, rectangles, filled = true) => {
  if (!gc_active(gc)) return
  const pixel = gc_pixel(gc, foreground(gc))
  const width = line_width(gc), op = gc_blend(gc, 'src')
  for (const rect of rectangles) {
    const clip = gc_clip(state, gc, drawable, rect)
    if (clip !== null && clip.length === 0) continue
    if (filled) {
      if (gc_values(gc)?.fillStyle === FILL_TILED) tiled_fill(state, drawable, gc, rect, clip)
      else fill(state, drawable, rect, pixel, op, clip)
      continue
    }
    const edges = [
      { x: rect.x, y: rect.y, width: rect.width, height: width },
      { x: rect.x, y: rect.y + rect.height - width, width: rect.width, height: width },
      { x: rect.x, y: rect.y, width, height: rect.height },
      { x: rect.x + rect.width - width, y: rect.y, width, height: rect.height },
    ]
    for (const edge of edges) fill(state, drawable, edge, pixel, op, clip)
  }
}
const segment = (state, drawable, a, b, width, pixel, op, clip) => {
  const dx = b.x - a.x
  const dy = b.y - a.y, length = Math.hypot(dx, dy) || 1, nx = (-dy / length) * (width / 2)
  const ny = (dx / length) * (width / 2), ax = a.x + 0.5, ay = a.y + 0.5, bx = b.x + 0.5, by = b.y + 0.5
  const corners = [{ x: ax + nx, y: ay + ny }, { x: bx + nx, y: by + ny }, { x: bx - nx, y: by - ny }, {
    x: ax - nx,
    y: ay - ny,
  }]
  triangles(
    state,
    drawable,
    [corners[0], corners[1], corners[2], corners[0], corners[2], corners[3]],
    op,
    clip,
    pixel,
  )
}
export const paint_lines = (state, drawable, gc, points, closed = false) => {
  if (!gc_active(gc)) return
  const pixel = gc_pixel(gc, foreground(gc)), op = gc_blend(gc, 'src')
  const width = line_width(gc), clip = gc_clip(state, gc, drawable, vertex_box(points))
  if (clip !== null && clip.length === 0) return
  for (let index = 1; index < points.length; index++) {
    segment(state, drawable, points[index - 1], points[index], width, pixel, op, clip)
  }
  if (closed && points.length > 2) segment(state, drawable, points[points.length - 1], points[0], width, pixel, op, clip)
}
const arc_points = (arc) => {
  const cx = arc.x + arc.width / 2
  const cy = arc.y + arc.height / 2, rx = arc.width / 2, ry = arc.height / 2
  const start = ((arc.angle1 / 64) * Math.PI) / 180, sweep = ((arc.angle2 / 64) * Math.PI) / 180
  const steps = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP)), points = []
  for (let index = 0; index <= steps; index++) {
    const angle = start + (sweep * index) / steps
    points.push({ x: Math.round(cx + Math.cos(angle) * rx), y: Math.round(cy + Math.sin(angle) * ry) })
  }
  return { center: { x: Math.round(cx), y: Math.round(cy) }, points }
}
export const paint_arcs = (state, drawable, gc, arcs, filled = false) => {
  if (!gc_active(gc)) return
  const pixel = gc_pixel(gc, foreground(gc)), op = gc_blend(gc, 'src')
  for (const arc of arcs) {
    const shape = arc_points(arc)
    if (!filled) {
      paint_lines(state, drawable, gc, shape.points)
      continue
    }
    const vertices = []
    for (let index = 1; index < shape.points.length; index++) {
      vertices.push(shape.center, shape.points[index - 1], shape.points[index])
    }
    triangles(state, drawable, vertices, op, gc_clip(state, gc, drawable, vertex_box(vertices)), pixel)
  }
}
export const paint_poly = (state, drawable, gc, points, fillRule = 0) => {
  if (!gc_active(gc)) return
  if (points.length < 3) {
    paint_lines(state, drawable, gc, points, true)
    return
  }
  const vertices = []
  for (let index = 1; index + 1 < points.length; index++) vertices.push(points[0], points[index], points[index + 1])
  triangles(
    state,
    drawable,
    vertices,
    gc_blend(gc, 'src'),
    gc_clip(state, gc, drawable, vertex_box(points)),
    gc_pixel(gc, foreground(gc)),
  )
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
      out[y * stride + (x >> 3)] |= 1 << (x & 7)
    }
  }
  return out
}
const compose_headless = async (state) => {
  const { compose } = await import('../backend/compositor.js')
  if (compose(state) !== true) return
  const renderer = renderer_of(state)
  if (renderer !== null) await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
}
const readback_source = (state, record) => {
  if (record?.type === 'window') {
    const source = source_image(record)
    if (source !== null) return source
  }
  return drawable_image(state, record)
}
const readback_of = async (state, renderer, entry) => {
  const drawable = readback_source(state, entry.drawable)
  if (drawable === null) return null
  const area = { x: entry.x, y: entry.y, width: entry.width, height: entry.height }
  const pixels = await Promise.resolve(renderer.readback(drawable, area)).catch(the_error)
  return pixels instanceof Error || pixels == null ? null : pixels
}
const aligned_reply = (data) => {
  const pad = (4 - (data.length & 3)) & 3
  if (pad === 0) return data
  const out = new Uint8Array(data.length + pad)
  out.set(data)
  return out
}
const reply_header = (entry, data) => {
  const header = new Uint8Array(32), view = new DataView(header.buffer), little = entry.client.little
  view.setUint8(0, 1)
  view.setUint8(1, entry.depth)
  view.setUint16(2, entry.seq & 0xffff, little)
  view.setUint32(4, data.length >> 2, little)
  view.setUint32(8, entry.drawable.visual ?? 0, little)
  return header
}
// Header and body stay separate so the server's output concat is the only copy.
const send_reply = (entry, pixels) => {
  const data = aligned_reply(entry.format === 1 ? pack_bits(pixels, entry.width, entry.height) : pixels)
  entry.client.out.push(reply_header(entry, data), data)
  return true
}
const invoke_sink = async (entry, pixels) =>
  entry.sink === undefined
    ? send_reply(entry, pixels)
    : (await Promise.resolve(entry.sink(pixels)).catch(the_error)) === true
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
