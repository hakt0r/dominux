// raster — non-zero winding scanline coverage with vertical supersampling.
// One float scratch row is reused across glyphs so rendering allocates once.

const SUB_SCANLINES = 4
const MAX_COVERAGE = 255

let scratch = new Float64Array(0)

export const rasterize = (paths, width, height) => {
  const coverage = new Uint8Array(width * height)
  if (width <= 0 || height <= 0 || paths.length === 0) return coverage
  const edges = collect_edges(paths)
  const accumulator = scratch_of(width)
  for (let row = 0; row < height; row++) {
    accumulator.fill(0)
    for (let sample = 0; sample < SUB_SCANLINES; sample++) {
      accumulate_row(edges, row + (sample + 0.5) / SUB_SCANLINES, accumulator, width)
    }
    write_row(coverage, row, width, accumulator)
  }
  return coverage
}

const scratch_of = (width) => {
  if (scratch.length < width) scratch = new Float64Array(width)
  return scratch.subarray(0, width)
}

const collect_edges = (paths) => {
  const edges = []
  for (const path of paths) append_edges(edges, path)
  return edges
}

const append_edges = (edges, path) => {
  for (let index = 0; index < path.length; index++) {
    const from = path[index]
    const to = path[(index + 1) % path.length]
    if (from[1] === to[1]) continue
    edges.push({ x0: from[0], y0: from[1], x1: to[0], y1: to[1] })
  }
}

const accumulate_row = (edges, y, accumulator, width) => {
  const crossings = collect_crossings(edges, y)
  if (crossings.length < 2) return
  crossings.sort(by_x)
  let winding = 0
  let start = 0
  for (const crossing of crossings) {
    const before = winding
    winding += crossing.direction
    if (before === 0 && winding !== 0) start = crossing.x
    else if (before !== 0 && winding === 0) add_span(accumulator, start, crossing.x, width)
  }
}

const collect_crossings = (edges, y) => {
  const crossings = []
  for (const edge of edges) {
    const down = edge.y0 <= y && edge.y1 > y
    const up = edge.y1 <= y && edge.y0 > y
    if (!down && !up) continue
    const t = (y - edge.y0) / (edge.y1 - edge.y0)
    crossings.push({ x: edge.x0 + t * (edge.x1 - edge.x0), direction: down ? 1 : -1 })
  }
  return crossings
}

const by_x = (left, right) => left.x - right.x

const add_span = (accumulator, start, end, width) => {
  const left = Math.max(start, 0)
  const right = Math.min(end, width)
  if (right <= left) return
  const first = Math.floor(left)
  const last = Math.ceil(right) - 1
  for (let pixel = first; pixel <= last; pixel++) {
    const overlap = Math.min(right, pixel + 1) - Math.max(left, pixel)
    if (overlap > 0) accumulator[pixel] += overlap
  }
}

const write_row = (coverage, row, width, accumulator) => {
  const base = row * width
  for (let column = 0; column < width; column++) {
    const value = (accumulator[column] * MAX_COVERAGE) / SUB_SCANLINES
    coverage[base + column] = Math.min(MAX_COVERAGE, Math.round(value))
  }
}
