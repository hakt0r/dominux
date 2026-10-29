// pictures — RENDER picture records, the PictFormat table and imported pixmaps.

import { CP } from '../protocol/render.js'
import { add_resource } from './resources.js'

export const PICT_TYPE = Object.freeze({ Indexed: 0, Direct: 1 })

const channels = (red, green, blue, alpha) => [
  red[0], red[1], green[0], green[1], blue[0], blue[1], alpha[0], alpha[1],
]

export const PICT_FORMATS = Object.freeze([
  Object.freeze({ id: 1, type: PICT_TYPE.Indexed, depth: 1, direct: null }),
  Object.freeze({ id: 2, type: PICT_TYPE.Indexed, depth: 8, direct: null }),
  Object.freeze({ id: 3, type: PICT_TYPE.Indexed, depth: 24, direct: null }),
  Object.freeze({ id: 4, type: PICT_TYPE.Indexed, depth: 32, direct: null }),
  Object.freeze({ id: 5, type: PICT_TYPE.Direct, depth: 24, direct: channels([16, 0xff], [8, 0xff], [0, 0xff], [0, 0]) }),
  Object.freeze({ id: 6, type: PICT_TYPE.Direct, depth: 24, direct: channels([0, 0xff], [8, 0xff], [16, 0xff], [0, 0]) }),
])

export const picture_format = (depth) =>
  PICT_FORMATS.find((format) => format.depth === depth && format.type === PICT_TYPE.Indexed) ?? PICT_FORMATS[2]

export const format_by_id = (id) => PICT_FORMATS.find((format) => format.id === id) ?? PICT_FORMATS[2]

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
}

export const write_pict_depth = (w, depth) => {
  w.u8(depth.depth).pad(1).u16(depth.visuals.length).pad(4)
  for (const visual of depth.visuals) w.u32(visual.id).u32(picture_format(depth.depth).id)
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
    r.skip((((width * depth + 31) & ~31) >>> 3) * height)
    glyphset.glyphs.set(ids[i], { width, height, x, y, xOff, yOff })
  }
}

export const drop_glyphs = (glyphset, r) => {
  const count = r.u32()
  for (let i = 0; i < count; i++) glyphset.glyphs.delete(r.u32())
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
