const MAX_SUBDIVISION = 10, FLATNESS = 0.3
const SUB_SCANLINES = 4, MAX_COVERAGE = 255
const EMPTY = new Uint8Array(0)
const bounds_of = (contours) => {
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
const midpoint = (left, right) => ({ x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 })
const flat_enough = (from, control, to) => {
  const dx = to.x - from.x, dy = to.y - from.y, length2 = dx * dx + dy * dy
  if (length2 === 0) return Math.hypot(control.x - from.x, control.y - from.y) <= FLATNESS
  const cross = (control.x - from.x) * dy - (control.y - from.y) * dx
  return cross * cross <= FLATNESS * FLATNESS * length2
}
const subdivide = (path, from, control, to, depth) => {
  if (depth >= MAX_SUBDIVISION || flat_enough(from, control, to)) {
    path.push([to.x, to.y])
    return
  }
  const left = midpoint(from, control), right = midpoint(control, to), middle = midpoint(left, right)
  subdivide(path, from, left, middle, depth + 1)
  subdivide(path, middle, right, to, depth + 1)
}
const emit_quadratic = (path, from, control, to) => {
  if (control === null) {
    path.push([to.x, to.y])
    return
  }
  subdivide(path, from, control, to, 0)
}
const flatten_contour = (points) => {
  const count = points.length, first = points[0], last = points[count - 1]
  const start = first.on ? first : last.on ? last : midpoint(last, first),
    from = first.on ? 1 : 0,
    path = [[start.x, start.y]]
  let current = start, control = null
  for (let step = 0; step < count; step++) {
    const point = points[(from + step) % count]
    if (point.on) {
      emit_quadratic(path, current, control, point)
      control = null
      current = point
      continue
    }
    if (control !== null) {
      const implied = midpoint(control, point)
      emit_quadratic(path, current, control, implied)
      current = implied
    }
    control = point
  }
  if (control !== null) emit_quadratic(path, current, control, start)
  return path
}
const flatten_contours = (contours, to_pixel) =>
  contours.map((contour) => flatten_contour(contour.map(to_pixel))).filter((path) => path.length >= 3)
let scratch = new Float64Array(0)
const add_span = (accumulator, start, end, width) => {
  const left = Math.max(start, 0), right = Math.min(end, width)
  if (right <= left) return
  for (let pixel = Math.floor(left); pixel <= Math.ceil(right) - 1; pixel++) {
    const overlap = Math.min(right, pixel + 1) - Math.max(left, pixel)
    if (overlap > 0) accumulator[pixel] += overlap
  }
}
const rasterize = (paths, width, height) => {
  const coverage = new Uint8Array(width * height)
  if (width <= 0 || height <= 0 || paths.length === 0) return coverage
  const edges = []
  for (const path of paths) {
    for (let index = 0; index < path.length; index++) {
      const from = path[index], to = path[(index + 1) % path.length]
      if (from[1] !== to[1]) edges.push({ x0: from[0], y0: from[1], x1: to[0], y1: to[1] })
    }
  }
  if (scratch.length < width) scratch = new Float64Array(width)
  const accumulator = scratch.subarray(0, width)
  for (let row = 0; row < height; row++) {
    accumulator.fill(0)
    for (let sample = 0; sample < SUB_SCANLINES; sample++) {
      const y = row + (sample + 0.5) / SUB_SCANLINES, crossings = []
      for (const edge of edges) {
        const down = edge.y0 <= y && edge.y1 > y, up = edge.y1 <= y && edge.y0 > y
        if (!down && !up) continue
        const t = (y - edge.y0) / (edge.y1 - edge.y0)
        crossings.push({ x: edge.x0 + t * (edge.x1 - edge.x0), direction: down ? 1 : -1 })
      }
      if (crossings.length < 2) continue
      crossings.sort((left, right) => left.x - right.x)
      let winding = 0, start = 0
      for (const crossing of crossings) {
        const before = winding
        winding += crossing.direction
        if (before === 0 && winding !== 0) start = crossing.x
        else if (before !== 0 && winding === 0) add_span(accumulator, start, crossing.x, width)
      }
    }
    const base = row * width
    for (let column = 0; column < width; column++) {
      coverage[base + column] = Math.min(MAX_COVERAGE, Math.round((accumulator[column] * MAX_COVERAGE) / SUB_SCANLINES))
    }
  }
  return coverage
}
export const blank_glyph = (advance) => ({ width: 0, height: 0, left: 0, top: 0, advance, coverage: EMPTY })
export const raster_glyph = (contours, scale, advance) => {
  const bounds = bounds_of(contours), left = Math.floor(bounds.min_x * scale), right = Math.ceil(bounds.max_x * scale)
  const top = Math.ceil(bounds.max_y * scale),
    bottom = Math.floor(bounds.min_y * scale),
    width = Math.max(0, right - left),
    height = Math.max(0, top - bottom)
  if (width === 0 || height === 0) return blank_glyph(advance)
  const paths = flatten_contours(
    contours,
    (point) => ({ x: point.x * scale - left, y: top - point.y * scale, on: point.on }),
  )
  return { width, height, left, top, advance, coverage: rasterize(paths, width, height) }
}
const blend_pixel = (frame, at, color, coverage) => {
  const alpha = coverage / 255, keep = 1 - alpha
  frame[at] = Math.round(color[2] * alpha + frame[at] * keep)
  frame[at + 1] = Math.round(color[1] * alpha + frame[at + 1] * keep)
  frame[at + 2] = Math.round(color[0] * alpha + frame[at + 2] * keep)
  frame[at + 3] = 255
}
export const surface_of = (frame, options) => {
  const bytes = (frame instanceof Uint8Array ? frame : frame?.data) ?? EMPTY, pixels = Math.floor(bytes.length / 4)
  const declared_width = options.width ?? frame?.width, declared_height = options.height ?? frame?.height
  const width = declared_width ?? (declared_height ? pixels / declared_height : pixels),
    height = declared_height ?? (declared_width ? pixels / declared_width : 1)
  return { data: bytes, width: Math.max(0, Math.floor(width)), height: Math.max(0, Math.floor(height)) }
}
export const paint_glyph = (surface, ink, pen, baseline, limit, color) => {
  if (ink.coverage.length === 0) return 0
  const origin_x = pen + ink.left, origin_y = baseline - ink.top
  let painted = 0
  for (let row = 0; row < ink.height; row++) {
    const y = origin_y + row
    if (y < 0 || y >= surface.height) continue
    for (let column = 0; column < ink.width; column++) {
      const coverage = ink.coverage[row * ink.width + column]
      if (coverage === 0) continue
      const x = origin_x + column
      if (x < 0 || x >= surface.width || x >= limit) continue
      blend_pixel(surface.data, (y * surface.width + x) * 4, color, coverage)
      painted += 1
    }
  }
  return painted > 0 ? 1 : 0
}
