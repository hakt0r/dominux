// pictures — RENDER picture records, the PictFormat table and imported pixmaps.

import { CP } from '../protocol/render.js'
import { add_resource } from './resources.js'

export const PICT_TYPE = Object.freeze({ Indexed: 0, Direct: 1 })

const direct = (red, green, blue, alpha) => [...red, ...green, ...blue, ...alpha]

export const PICT_FORMATS = Object.freeze([
  Object.freeze({ id: 1, type: PICT_TYPE.Indexed, depth: 1, direct: null }),
  Object.freeze({ id: 2, type: PICT_TYPE.Indexed, depth: 8, direct: null }),
  Object.freeze({ id: 3, type: PICT_TYPE.Direct, depth: 24, direct: direct([16, 0xff], [8, 0xff], [0, 0xff], [0, 0]) }),
  Object.freeze({ id: 4, type: PICT_TYPE.Direct, depth: 32, direct: direct([16, 0xff], [8, 0xff], [0, 0xff], [24, 0xff]) }),
  Object.freeze({ id: 5, type: PICT_TYPE.Direct, depth: 32, direct: direct([0, 0xff], [8, 0xff], [16, 0xff], [24, 0xff]) }),
])

export const format_by_id = (id) => PICT_FORMATS.find((format) => format.id === id) ?? PICT_FORMATS[2]

const DEPTH_FORMAT = Object.freeze({ 1: 1, 8: 2, 24: 3, 32: 4 })

export const picture_format = (depth) => format_by_id(DEPTH_FORMAT[depth] ?? 3)

export const direct_for_depth = (depth) => picture_format(depth).direct

export const create_picture = (state, client, pid, drawable, format, values = {}) => {
  const record = { type: 'picture', id: pid, drawable, format, values: { ...values }, source: null, release: null }
  return add_resource(state, client, pid, record) ? record : null
}

export const free_picture = (state, id) => state.resources.delete(id)

export const import_pixmap = (state, client, id, spec) => {
  const record = {
    type: 'pixmap',
    id,
    owner: client.id,
    drawable: 0,
    width: spec.width ?? 0,
    height: spec.height ?? 0,
    depth: spec.depth ?? 24,
    bpp: spec.bpp ?? 32,
    stride: spec.stride ?? 0,
    strides: spec.strides ?? [],
    offsets: spec.offsets ?? [],
    fd: spec.fd ?? -1,
  }
  state.resources.set(id, record)
  return record
}

export const read_point = (r) => ({ x: r.i32(), y: r.i32() })

export const read_stops = (r) => {
  const count = r.u32()
  const stops = []
  for (let i = 0; i < count; i++) stops.push({ x: r.i32(), red: r.u16(), green: r.u16(), blue: r.u16(), alpha: r.u16() })
  return stops
}

export const read_linear_gradient = (r) => ({ type: 'linear', p1: read_point(r), p2: read_point(r), stops: read_stops(r) })

export const read_radial_gradient = (r) => ({
  type: 'radial',
  inner: read_point(r),
  outer: read_point(r),
  innerRadius: r.i32(),
  outerRadius: r.i32(),
  stops: read_stops(r),
})

export const read_conical_gradient = (r) => ({
  type: 'conical',
  center: read_point(r),
  angle: r.i32(),
  stops: read_stops(r),
})

export const write_pict_format = (w, format) => {
  w.u32(format.id).u8(format.type).u8(format.depth).pad(2)
  for (const value of format.direct ?? [0, 0, 0, 0, 0, 0, 0, 0]) w.u16(value)
  w.u32(0)
}

export const write_pict_depth = (w, depth) => {
  w.u8(depth.depth).pad(1).u16(depth.visuals.length).pad(4)
  for (const visual of depth.visuals) w.u32(visual.id).u32(picture_format(depth.depth).id)
}

const glyph_stride = (width, depth) => ((width * depth + 31) & ~31) >>> 3

const unpack_one_bit = (row, bitmap, offset, width) => {
  for (let x = 0; x < width; x++) {
    bitmap[offset + x] = (row[x >> 3] & (0x80 >> (x & 7))) !== 0 ? 0xff : 0
  }
}

const read_bitmap = (r, width, height, depth) => {
  const source_stride = glyph_stride(width, depth)
  const stride = (width + 3) & ~3
  const bitmap = new Uint8Array(stride * height)
  for (let y = 0; y < height; y++) {
    const row = r.take(source_stride)
    if (depth === 8) bitmap.set(row.subarray(0, width), y * stride)
    else if (depth === 1) unpack_one_bit(row, bitmap, y * stride, width)
  }
  return { bitmap, stride }
}

export const read_glyphs = (glyphset, r) => {
  const count = r.u32()
  const ids = []
  for (let i = 0; i < count; i++) ids.push(r.u32())
  const depth = format_by_id(glyphset.format).depth
  for (let i = 0; i < count; i++) {
    const width = r.u16()
    const height = r.u16()
    const x = r.i16()
    const y = r.i16()
    const xOff = r.i16()
    const yOff = r.i16()
    const decoded = read_bitmap(r, width, height, depth)
    glyphset.glyphs.set(ids[i], { width, height, x, y, xOff, yOff, depth, bitmap: decoded.bitmap, stride: decoded.stride, atlas: null })
  }
  return ids
}

export const drop_glyphs = (glyphset, r) => {
  const count = r.u32()
  for (let i = 0; i < count; i++) glyphset.glyphs.delete(r.u32())
}

const mix = (from, to, t) => Math.round(from + (to - from) * t)

const sample_stops = (stops, position) => {
  if (stops.length === 0) return { red: 0, green: 0, blue: 0, alpha: 0 }
  if (position <= stops[0].x) return stops[0]
  for (let index = 1; index < stops.length; index++) {
    const lower = stops[index - 1]
    const upper = stops[index]
    if (position > upper.x) continue
    const t = (position - lower.x) / ((upper.x - lower.x) || 1)
    return {
      red: mix(lower.red, upper.red, t),
      green: mix(lower.green, upper.green, t),
      blue: mix(lower.blue, upper.blue, t),
      alpha: mix(lower.alpha, upper.alpha, t),
    }
  }
  return stops[stops.length - 1]
}

const channel = (value) => Math.max(0, Math.min(0xff, Math.round((value ?? 0xffff) / 0x101)))

export const gradient_pixels = (stops, count) => {
  const sorted = [...stops].sort((left, right) => left.x - right.x)
  const start = sorted[0]?.x ?? 0
  const span = (sorted[sorted.length - 1]?.x ?? 0) - start || 1
  const bytes = new Uint8Array(count * 4)
  for (let index = 0; index < count; index++) {
    const color = sample_stops(sorted, start + (span * index) / Math.max(1, count - 1))
    bytes[index * 4] = channel(color.blue)
    bytes[index * 4 + 1] = channel(color.green)
    bytes[index * 4 + 2] = channel(color.red)
    bytes[index * 4 + 3] = channel(color.alpha)
  }
  return bytes
}

export const read_picture_values = (r, mask) => {
  const values = {}
  if (mask & CP.Repeat) values.repeat = r.u32()
  if (mask & CP.AlphaMap) values.alphaMap = r.u32()
  if (mask & CP.AlphaXOrigin) { values.alphaXOrigin = r.i16(); r.pad(2) }
  if (mask & CP.AlphaYOrigin) { values.alphaYOrigin = r.i16(); r.pad(2) }
  if (mask & CP.ClipXOrigin) { values.clipXOrigin = r.i16(); r.pad(2) }
  if (mask & CP.ClipYOrigin) { values.clipYOrigin = r.i16(); r.pad(2) }
  if (mask & CP.ClipMask) values.clipMask = r.u32()
  if (mask & CP.GraphicsExposure) values.graphicsExposure = r.u32()
  if (mask & CP.SubwindowMode) values.subwindowMode = r.u32()
  if (mask & CP.PolyEdge) values.polyEdge = r.u32()
  if (mask & CP.PolyMode) values.polyMode = r.u32()
  if (mask & CP.Dither) values.dither = r.u32()
  if (mask & CP.ComponentAlpha) values.componentAlpha = r.u32()
  return values
}
