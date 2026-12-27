// cursor-art — the bundled 32x32 arrow from Xfr (BGRA, straight alpha).

export const ARROW_WIDTH = 32
export const ARROW_HEIGHT = 32
export const ARROW_HOTSPOT = Object.freeze({ x: 7, y: 1 })
export const RIGHT_PTR_HOTSPOT = Object.freeze({ x: 24, y: 1 })

const ARROW_BASE64 = [
  '////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////',
  'AP///wD///8A////AP///w3h4eGapaWlR////wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8T6+vr2sDAwP+dnZ3mAAAAAf///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A9fX1Gevr6+FlZWX/aWlp',
  '/42NjeIAAAAB////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8A////AP///wD///8A////APHx8STq6urrVlZW/wAAAP98fHz/goKC1AAAAAH/',
  '//8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wDz8/Mr5+fn8klJSf8AAAD/AAAA/46Ojv90dHTCAAAAAf///wD///8A////',
  'AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A',
  '////AP///wD///8A9vb2Nujo6PZCQkL/AAAA/wAAAP8AAAD/oKCg/2dnZ64AAAAB////AP///wD///8A////AP///wD/',
  '//8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////APDw',
  '8EPl5eX5NjY2/wAAAP8AAAD/AAAA/wAAAP+zs7P/VlZWlwAAAAH///8A////AP///wD///8A////AP///wD///8A////',
  'AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wDs7OxS4eHh/CsrK/8AAAD/',
  'AAAA/wAAAP8AAAD/AAAA/8bGxv9DQ0N9AAAAAf///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8A////AP///wD///8A////AP///wD///8A////AP///wD///8A6urqYtra2v4hISH/AAAA/wAAAP8AAAD/AAAA/wAA',
  'AP8AAAD/2NjY/yUlJWH///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////',
  'AP///wD///8A////AP///wD///8A////AO3t7XHT09P+GRkZ/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP/n5+f/',
  'BAQER////wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8A////AP///wDp6emCycnJ/xISEv8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AQEB/+Xl5f8AAAA0////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8B6+vr',
  'l729vf8MDAz/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8PDw//1tbW/wAAACH///8A////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////A+rq6qiwsLD/BwcH/wAAAP8A',
  'AAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/yMjI//Dw8P/AAAAD////wD///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wbq6uq4oqKi/wMDA/8AAAD/AAAA/wAAAP8AAAD/AAAA',
  '/wAAAP8AAAD/AAAA/wAAAP8AAAD/NTU1/7Kysv0AAAAC////AP///wD///8A////AP///wD///8A////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8K6urqx5OTk/8CAgL/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8A',
  'AAD/AAAA/wAAAP9ISEj/pKSk9gAAAAH///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP//',
  '/wD///8A////EOzs7NOIiIj/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA',
  '/1tbW/+Xl5fsAAAAAf///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///xbt7e3e',
  'cXFx/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/bW1t/4yMjN8A',
  'AAAB////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8c6+vr6GJiYv8AAAD/AAAA/wAA',
  'AP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP9/f3//f39/0QAAAAH///8A////',
  'AP///wD///8A////AP///wD///8A////AP///wD///8A////ANXV1ZfDw8P/T09P/xgYGP8AAAD/AAAA/wAAAP8AAAD/',
  'AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/AAAA/5GRkf9xcXG/AAAAAf///wD///8A////AP///wD/',
  '//8A////AP///wD///8A////AP///wD///8Ae3t7G4KCgsalpaXy1NTU/+Pj4/+ysrL/f39//0RERP8JCQn/AAAA/wAA',
  'AP8AAAD/AAAA/wAAAP8AAAD/AAAA/wAAAP8AAAD/pKSk/2VlZaoAAAAB////AP///wD///8A////AP///wD///8A////',
  'AP///wD///8A////AP///wD///8AAAAAAQAAAAEAAAAWKSkpV2hoaKSxsbHl7Ozs/x8fH/8AAAD/AAAA/wAAAP8AAAD/',
  'AAAA/wAAAP8AAAD/AAAA/wAAAP+3t7f/U1NTkwAAAAH///8A////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8A////AP///wD///8A////AP///wD///8A7e3tDurq6uZDQ0P/AAAA/wAAAP8AAAD/TU1N/xYWFv8AAAD/AAAA/wAA',
  'AP8AAAD/AAAA/8jIyP8/Pz95AAAAAf///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////',
  'AP///wD///8A////AP///wHo6Oi7eHh4/wAAAP8AAAD/AAAA/wAAAP/Pz8//4uLi/0lJSf8AAAD/AAAA/wAAAP8AAAD/',
  '3Nzc/x4eHlz///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8A6OjofLKysv8BAQH/AAAA/wAAAP8AAAD/ICAg/9DQ0P9PT0+E1NTU+pCQkP8FBQX/AAAA/wAAAP/o6Oj/AAAAQ///',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////APPz8xbs7Oz9ExMT',
  '/wAAAP8AAAD/AAAA/wAAAP9xcXH/ioqK7QAAAAJGRkYdq6ur4MbGxv8fHx//AwMD/+Tk5P8AAAAx////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8Av7+/BLOzs97S0tL/R0dH/wAAAP8A',
  'AAD/AAAA/8PDw/9LS0ugAAAAAf///wAAAAADhYWFn+Hh4f5nZ2f/09PT/wAAAB7///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8AAAAAAmlpaXrGxsb3u7u7/y4uLv8XFxf/2dnZ',
  '/wAAADv///8A////AP///wAAAAABZWVlTsDAwPSBgYH3AAAACP///wD///8A////AP///wD///8A////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8A////AP///wD///8A////AAAAAAp+fn6k2dnZ/cjIyP+RkZHzAAAAA////wD/',
  '//8A////AP///wD///8AAAAACAAAABP///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AAAAAAE1NTUdb29vrSAgIF////8A////AP///wD///8A////',
  'AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A',
  '////AP///wD///8A////AP///wD///8A////AP///wAAAAAB////AP///wD///8A////AP///wD///8A////AP///wD/',
  '//8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP//',
  '/wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////AP///wD///8A////',
  'AP///wD///8A////AP///wD///8A////AA==',
].join('')

const RAW_ARROW = Uint8Array.from(atob(ARROW_BASE64), (char) => char.charCodeAt(0))

const flip_x = (bytes, width, height) => {
  const out = new Uint8Array(bytes.length)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4
      const to = (y * width + (width - 1 - x)) * 4
      out[to] = bytes[from]
      out[to + 1] = bytes[from + 1]
      out[to + 2] = bytes[from + 2]
      out[to + 3] = bytes[from + 3]
    }
  }
  return out
}

const LEFT_ARROW = flip_x(RAW_ARROW, ARROW_WIDTH, ARROW_HEIGHT)

export const arrow_bytes = () => LEFT_ARROW
export const right_ptr_bytes = () => RAW_ARROW

const hypot = Math.hypot

const segment_distance = (px, py, ax, ay, bx, by) => {
  const dx = bx - ax
  const dy = by - ay
  const length = dx * dx + dy * dy
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / length))
  return hypot(px - (ax + dx * t), py - (ay + dy * t))
}

const capsule = (ax, ay, bx, by, radius) => (x, y) => segment_distance(x, y, ax, ay, bx, by) - radius
const circle = (cx, cy, radius) => (x, y) => hypot(x - cx, y - cy) - radius
const ring = (cx, cy, radius, half) => (x, y) => Math.abs(hypot(x - cx, y - cy) - radius) - half

const box = (cx, cy, halfWidth, halfHeight, radius = 0) => (x, y) => {
  const dx = Math.abs(x - cx) - (halfWidth - radius)
  const dy = Math.abs(y - cy) - (halfHeight - radius)
  return Math.min(Math.max(dx, dy), 0) + hypot(Math.max(dx, 0), Math.max(dy, 0)) - radius
}

const polygon = (points) => (x, y) => {
  let distance = Infinity
  let inside = false
  for (let index = 0, previous = points.length - 1; index < points.length; previous = index++) {
    const [ax, ay] = points[previous]
    const [bx, by] = points[index]
    distance = Math.min(distance, segment_distance(x, y, ax, ay, bx, by))
    if (((ay > y) !== (by > y)) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside
  }
  return inside ? -distance : distance
}

const union = (...shapes) => (x, y) => {
  let distance = Infinity
  for (const shape of shapes) distance = Math.min(distance, shape(x, y))
  return distance
}

const normalize = (dx, dy) => {
  const length = hypot(dx, dy) || 1
  return { x: dx / length, y: dy / length }
}

const arrow_head = (tipX, tipY, directionX, directionY, length = 5, half = 3) => {
  const unit = normalize(directionX, directionY)
  const baseX = tipX - unit.x * length
  const baseY = tipY - unit.y * length
  const perpX = -unit.y * half
  const perpY = unit.x * half
  return polygon([[tipX, tipY], [baseX + perpX, baseY + perpY], [baseX - perpX, baseY - perpY]])
}

const double_arrow = (ax, ay, bx, by, thickness = 1.2, length = 5, half = 3) => union(
  capsule(ax, ay, bx, by, thickness),
  arrow_head(ax, ay, ax - bx, ay - by, length, half),
  arrow_head(bx, by, bx - ax, by - ay, length, half),
)

const single_arrow = (tipX, tipY, baseX, baseY, thickness = 1.2, length = 5, half = 3) => union(
  capsule(baseX, baseY, tipX, tipY, thickness),
  arrow_head(tipX, tipY, tipX - baseX, tipY - baseY, length, half),
)

const rasterize = (width, height, shape, rim = 1) => {
  const samples = 4
  const total = samples * samples
  const bytes = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let outer = 0
      let core = 0
      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const distance = shape(x + (sx + 0.5) / samples, y + (sy + 0.5) / samples)
          if (distance <= rim) outer++
          if (distance <= 0) core++
        }
      }
      if (outer === 0) continue
      const at = (y * width + x) * 4
      const level = core === 0 ? 0 : Math.round((255 * core) / outer)
      bytes[at] = level
      bytes[at + 1] = level
      bytes[at + 2] = level
      bytes[at + 3] = Math.round((255 * outer) / total)
    }
  }
  return bytes
}

const SIZE = 24
const art = (shape, hotspotX, hotspotY) => Object.freeze({
  width: SIZE, height: SIZE, hotspotX, hotspotY, bytes: rasterize(SIZE, SIZE, shape),
})

const text_shape = (x, y) => Math.min(
  capsule(12, 4, 12, 20, 1.2)(x, y),
  capsule(8.5, 2.5, 15.5, 2.5, 1.2)(x, y),
  capsule(8.5, 21.5, 15.5, 21.5, 1.2)(x, y),
)

const vertical_text_shape = (x, y) => Math.min(
  capsule(4, 12, 20, 12, 1.2)(x, y),
  capsule(2.5, 8.5, 2.5, 15.5, 1.2)(x, y),
  capsule(21.5, 8.5, 21.5, 15.5, 1.2)(x, y),
)

const wait_shape = polygon([[4, 2], [20, 2], [12.5, 12], [20, 22], [4, 22], [11.5, 12]])
const crosshair_shape = union(capsule(2, 12, 22, 12, 1.1), capsule(12, 2, 12, 22, 1.1))
const x_shape = union(capsule(4, 4, 20, 20, 1.2), capsule(20, 4, 4, 20, 1.2))
const move_shape = union(double_arrow(3, 12, 21, 12), double_arrow(12, 3, 12, 21))
const pointer_shape = union(
  box(13, 15, 5, 5, 2.5),
  capsule(10, 14, 10, 4.5, 1.8),
  capsule(14.5, 14, 18, 10.5, 1.7),
)
const grab_shape = union(
  box(12, 15, 5, 5, 2.5),
  capsule(8, 12, 8, 4, 1.4),
  capsule(10.8, 11, 10.8, 2.5, 1.4),
  capsule(13.6, 11.5, 13.6, 3, 1.4),
  capsule(16.2, 13, 16.2, 5, 1.4),
  capsule(6, 13, 3.5, 9, 1.5),
)
const not_allowed_shape = union(ring(12, 12, 8.5, 1.2), capsule(6, 6, 18, 18, 1.2))
const target_shape = union(
  ring(12, 12, 8.2, 1.1),
  capsule(12, 2, 12, 7, 1),
  capsule(12, 17, 12, 22, 1),
  capsule(2, 12, 7, 12, 1),
  capsule(17, 12, 22, 12, 1),
  circle(12, 12, 1.8),
)
const help_shape = union(
  polygon([[3, 2], [3, 18], [7, 14], [10, 21], [13, 20], [10, 13], [16, 13]]),
  capsule(14.5, 6.5, 17, 5.5, 1),
  capsule(17, 5.5, 19, 7.5, 1),
  capsule(19, 7.5, 17.5, 10, 1),
  capsule(17.5, 10, 17, 11.5, 1),
  circle(17, 14.5, 1.1),
)
const left_arrow = Object.freeze({
  width: ARROW_WIDTH, height: ARROW_HEIGHT, hotspotX: ARROW_HOTSPOT.x, hotspotY: ARROW_HOTSPOT.y, bytes: LEFT_ARROW,
})
const right_arrow = Object.freeze({
  width: ARROW_WIDTH, height: ARROW_HEIGHT, hotspotX: RIGHT_PTR_HOTSPOT.x, hotspotY: RIGHT_PTR_HOTSPOT.y, bytes: RAW_ARROW,
})
const text = art(text_shape, 11, 12)
const vertical_text = art(vertical_text_shape, 11, 11)
const wait = art(wait_shape, 11, 11)
const crosshair = art(crosshair_shape, 11, 11)
const x_cursor = art(x_shape, 11, 11)
const move = art(move_shape, 11, 11)
const pointer = art(pointer_shape, 10, 4)
const grab = art(grab_shape, 11, 11)
const not_allowed = art(not_allowed_shape, 11, 11)
const target = art(target_shape, 11, 11)
const help = art(help_shape, 2, 2)
const ew_resize = art(double_arrow(2, 12, 22, 12), 11, 11)
const ns_resize = art(double_arrow(12, 2, 12, 22), 11, 11)
const nwse_resize = art(double_arrow(4, 4, 20, 20), 11, 11)
const nesw_resize = art(double_arrow(20, 4, 4, 20), 11, 11)
const e_resize = art(single_arrow(22, 12, 2, 12), 20, 11)
const w_resize = art(single_arrow(2, 12, 22, 12), 3, 11)
const n_resize = art(single_arrow(12, 2, 12, 22), 11, 3)
const s_resize = art(single_arrow(12, 22, 12, 2), 11, 20)
const nw_resize = art(single_arrow(4, 4, 20, 20), 4, 4)
const ne_resize = art(single_arrow(20, 4, 4, 20), 19, 4)
const sw_resize = art(single_arrow(4, 20, 20, 4), 4, 19)
const se_resize = art(single_arrow(20, 20, 4, 4), 19, 19)

export const BUILTIN_SHAPES = Object.freeze({
  default: left_arrow,
  left_ptr: left_arrow,
  arrow: left_arrow,
  top_left_arrow: left_arrow,
  right_ptr: right_arrow,
  text,
  xterm: text,
  vertical_text,
  'vertical-text': vertical_text,
  wait,
  watch: wait,
  crosshair,
  cross: crosshair,
  tcross: crosshair,
  plus: crosshair,
  cell: crosshair,
  x_cursor,
  move,
  fleur: move,
  'all-scroll': move,
  sizing: move,
  pointer,
  hand2: pointer,
  hand: pointer,
  grab,
  hand1: grab,
  help,
  question_arrow: help,
  'not-allowed': not_allowed,
  crossed_circle: not_allowed,
  pirate: not_allowed,
  target,
  copy: target,
  alias: target,
  'dnd-copy': target,
  'dnd-link': target,
  'zoom-in': target,
  'zoom-out': target,
  'ew-resize': ew_resize,
  'col-resize': ew_resize,
  h_double_arrow: ew_resize,
  sb_h_double_arrow: ew_resize,
  'ns-resize': ns_resize,
  'row-resize': ns_resize,
  v_double_arrow: ns_resize,
  sb_v_double_arrow: ns_resize,
  'nwse-resize': nwse_resize,
  bd_double_arrow: nwse_resize,
  'nesw-resize': nesw_resize,
  fd_double_arrow: nesw_resize,
  'e-resize': e_resize,
  right_side: e_resize,
  'w-resize': w_resize,
  left_side: w_resize,
  'n-resize': n_resize,
  top_side: n_resize,
  's-resize': s_resize,
  bottom_side: s_resize,
  'nw-resize': nw_resize,
  top_left_corner: nw_resize,
  'ne-resize': ne_resize,
  top_right_corner: ne_resize,
  'sw-resize': sw_resize,
  bottom_left_corner: sw_resize,
  'se-resize': se_resize,
  bottom_right_corner: se_resize,
})
