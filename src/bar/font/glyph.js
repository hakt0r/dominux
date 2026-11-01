// glyph — simple and composite TrueType outlines, quadratic flattening.
// Coordinates stay in font units until the caller supplies a pixel mapping.

const MAX_COMPONENT_DEPTH = 8
const MAX_SUBDIVISION = 10
const FLATNESS = 0.3

const ON_CURVE = 0x01
const X_SHORT = 0x02
const Y_SHORT = 0x04
const REPEAT = 0x08
const X_SAME = 0x10
const Y_SAME = 0x20

const ARG_WORDS = 0x0001
const ARGS_XY = 0x0002
const HAVE_SCALE = 0x0008
const MORE_COMPONENTS = 0x0020
const HAVE_XY_SCALE = 0x0040
const HAVE_2X2 = 0x0080

export const read_glyph = (source, gid, depth = 0) => {
  const { view, loca, glyf_offset, num_glyphs } = source
  if (!Number.isInteger(gid) || gid < 0 || gid >= num_glyphs || depth > MAX_COMPONENT_DEPTH) return []
  const start = loca[gid]
  const end = loca[gid + 1]
  if (end <= start) return []
  const base = glyf_offset + start
  const contours = view.getInt16(base)
  if (contours > 0) return read_simple(view, base, contours)
  if (contours === 0) return []
  return read_composite(source, base, depth)
}

const read_simple = (view, base, contours) => {
  const ends = read_ends(view, base, contours)
  const count = ends[contours - 1] + 1
  const instructions = view.getUint16(base + 10 + contours * 2)
  const start = base + 12 + contours * 2 + instructions
  const { flags, next } = read_flags(view, start, count)
  const xs = read_coords(view, next, count, flags, X_SHORT, X_SAME)
  const ys = read_coords(view, xs.next, count, flags, Y_SHORT, Y_SAME)
  return split_contours(ends, flags, xs.values, ys.values)
}

const read_ends = (view, base, count) => {
  const ends = []
  for (let index = 0; index < count; index++) ends.push(view.getUint16(base + 10 + index * 2))
  return ends
}

const read_flags = (view, at, count) => {
  const flags = new Uint8Array(count)
  let cursor = at
  let point = 0
  while (point < count) {
    const flag = view.getUint8(cursor++)
    flags[point++] = flag
    if ((flag & REPEAT) === 0) continue
    const repeat = view.getUint8(cursor++)
    for (let extra = 0; extra < repeat && point < count; extra++) flags[point++] = flag
  }
  return { flags, next: cursor }
}

const read_coords = (view, at, count, flags, short_bit, same_bit) => {
  const values = new Int32Array(count)
  let cursor = at
  let value = 0
  for (let index = 0; index < count; index++) {
    const flag = flags[index]
    if ((flag & short_bit) !== 0) {
      const delta = view.getUint8(cursor++)
      value += (flag & same_bit) !== 0 ? delta : -delta
    } else if ((flag & same_bit) === 0) {
      value += view.getInt16(cursor)
      cursor += 2
    }
    values[index] = value
  }
  return { values, next: cursor }
}

const split_contours = (ends, flags, xs, ys) => {
  const contours = []
  let first = 0
  for (const end of ends) {
    const points = []
    for (let index = first; index <= end; index++) {
      points.push({ x: xs[index], y: ys[index], on: (flags[index] & ON_CURVE) !== 0 })
    }
    contours.push(points)
    first = end + 1
  }
  return contours
}

const read_composite = (source, base, depth) => {
  const { view } = source
  const contours = []
  let at = base + 10
  let flags = 0
  do {
    flags = view.getUint16(at)
    const gid = view.getUint16(at + 2)
    at += 4
    const args = read_args(view, at, flags)
    at = args.next
    const matrix = read_matrix(view, at, flags)
    at = matrix.next
    append_transformed(contours, read_glyph(source, gid, depth + 1), matrix, args.dx, args.dy)
  } while ((flags & MORE_COMPONENTS) !== 0)
  return contours
}

const read_args = (view, at, flags) => {
  const words = (flags & ARG_WORDS) !== 0
  if ((flags & ARGS_XY) === 0) return { dx: 0, dy: 0, next: at + (words ? 4 : 2) }
  if (words) return { dx: view.getInt16(at), dy: view.getInt16(at + 2), next: at + 4 }
  return { dx: view.getInt8(at), dy: view.getInt8(at + 1), next: at + 2 }
}

const read_matrix = (view, at, flags) => {
  if ((flags & HAVE_SCALE) !== 0) {
    const scale = view.getInt16(at) / 16384
    return { a: scale, b: 0, c: 0, d: scale, next: at + 2 }
  }
  if ((flags & HAVE_XY_SCALE) !== 0) {
    return { a: view.getInt16(at) / 16384, b: 0, c: 0, d: view.getInt16(at + 2) / 16384, next: at + 4 }
  }
  if ((flags & HAVE_2X2) !== 0) {
    return {
      a: view.getInt16(at) / 16384,
      b: view.getInt16(at + 2) / 16384,
      c: view.getInt16(at + 4) / 16384,
      d: view.getInt16(at + 6) / 16384,
      next: at + 8,
    }
  }
  return { a: 1, b: 0, c: 0, d: 1, next: at }
}

const append_transformed = (target, contours, matrix, dx, dy) => {
  for (const contour of contours) {
    target.push(contour.map((point) => ({
      x: matrix.a * point.x + matrix.c * point.y + dx,
      y: matrix.b * point.x + matrix.d * point.y + dy,
      on: point.on,
    })))
  }
}

export const bounds_of = (contours) => {
  const bounds = { min_x: Infinity, min_y: Infinity, max_x: -Infinity, max_y: -Infinity }
  for (const contour of contours) {
    for (const point of contour) {
      if (point.x < bounds.min_x) bounds.min_x = point.x
      if (point.y < bounds.min_y) bounds.min_y = point.y
      if (point.x > bounds.max_x) bounds.max_x = point.x
      if (point.y > bounds.max_y) bounds.max_y = point.y
    }
  }
  return bounds
}

export const flatten_contours = (contours, to_pixel) => {
  const paths = []
  for (const contour of contours) {
    const path = flatten_contour(contour.map(to_pixel))
    if (path.length >= 3) paths.push(path)
  }
  return paths
}

const flatten_contour = (points) => {
  const count = points.length
  const first = points[0]
  const last = points[count - 1]
  const start = first.on ? first : last.on ? last : midpoint(last, first)
  const from = first.on ? 1 : 0
  const path = [[start.x, start.y]]
  let current = start
  let control = null
  for (let step = 0; step < count; step++) {
    const point = points[(from + step) % count]
    if (point.on) {
      emit_quadratic(path, current, control, point)
      control = null
      current = point
    } else {
      if (control !== null) {
        const implied = midpoint(control, point)
        emit_quadratic(path, current, control, implied)
        current = implied
      }
      control = point
    }
  }
  if (control !== null) emit_quadratic(path, current, control, start)
  return path
}

const emit_quadratic = (path, from, control, to) => {
  if (control === null) {
    path.push([to.x, to.y])
    return
  }
  subdivide(path, from, control, to, 0)
}

const subdivide = (path, from, control, to, depth) => {
  if (depth >= MAX_SUBDIVISION || flat_enough(from, control, to)) {
    path.push([to.x, to.y])
    return
  }
  const left = midpoint(from, control)
  const right = midpoint(control, to)
  const middle = midpoint(left, right)
  subdivide(path, from, left, middle, depth + 1)
  subdivide(path, middle, right, to, depth + 1)
}

const midpoint = (left, right) => ({ x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 })

const flat_enough = (from, control, to) => {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const length2 = dx * dx + dy * dy
  if (length2 === 0) return Math.hypot(control.x - from.x, control.y - from.y) <= FLATNESS
  const cross = (control.x - from.x) * dy - (control.y - from.y) * dx
  return cross * cross <= FLATNESS * FLATNESS * length2
}
