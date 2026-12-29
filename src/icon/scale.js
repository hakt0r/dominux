import { bytes_of } from './bytes.js'
const BPP = 4
const D_HEIGHT = 24
const D_MILLI = 1000
const D_TARGET = 22
const D_MIN = 12
const D_MAX_SIDE = 512
const D_MAX_PIXELS = 1_000_000
export const MAX_SOURCE_SIDE = D_MAX_SIDE
export const MAX_PIXELS = D_MAX_PIXELS
export const TARGET_SIZE = D_TARGET
const num = (v, f) => Number.isFinite(Number(v)) ? Number(v) : f
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
export const fits_limits = (width, height, max_side, max_pixels) =>
  width <= max_side && height <= max_side && width * height <= max_pixels
export const target_metrics = (
  { height = D_HEIGHT, milli = D_MILLI, pad = null, min = D_MIN, max = D_MAX_SIDE } = {},
) => {
  const ratio = clamp(num(milli, D_MILLI) / D_MILLI, 0.1, 8)
  const bar_height = num(height, D_HEIGHT)
  const inset = pad === null || pad === undefined ? bar_height / 3 : num(pad, bar_height / 3)
  const room = Math.max(1, bar_height - inset)
  const low = Math.max(1, Math.round(num(min, D_MIN)))
  const high = Math.max(low, Math.round(num(max, D_MAX_SIDE)))
  return Object.freeze({
    size: clamp(Math.round(room * ratio), low, high),
    height: num(height, D_HEIGHT),
    pad: inset,
    milli: Math.round(ratio * D_MILLI),
    ratio,
  })
}
export const target_size = (options = {}) => target_metrics(options).size
const to_rgba = (data, pixels) => {
  const rgba = new Uint8Array(pixels * BPP)
  for (let i = 0; i < pixels; i += 1) {
    const at = i * BPP
    rgba[at] = data[at + 1]
    rgba[at + 1] = data[at + 2]
    rgba[at + 2] = data[at + 3]
    rgba[at + 3] = data[at]
  }
  return rgba
}
export const decode_pixmap = (pixmap, { max_side = D_MAX_SIDE, max_pixels = D_MAX_PIXELS } = {}) => {
  if (!Array.isArray(pixmap) || pixmap.length < 3) return null
  const [width, height, raw] = pixmap
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null
  if (width > max_side || height > max_side || width * height > max_pixels) return null
  const data = bytes_of(raw)
  return data.length < width * height * BPP ? null : { width, height, rgba: to_rgba(data, width * height) }
}
const long_side = (icon) => Math.max(icon.width, icon.height)
const distance = (icon, target) => Math.abs(long_side(icon) - target)
export const nearest_pixmap = (pixmaps, target = D_TARGET, options = {}) => {
  if (!Array.isArray(pixmaps) || !(target > 0)) return null
  const decoded = pixmaps.map((p) => decode_pixmap(p, options)).filter((icon) => icon !== null)
  return decoded.length === 0
    ? null
    : decoded.reduce((best, icon) => distance(icon, target) < distance(best, target) ? icon : best)
}
const box_of = (start, end, source, scale) => {
  const first = Math.floor(start * scale)
  return [first, Math.min(Math.max(first + 1, Math.floor(end * scale)), source)]
}
const premultiply_sum = (icon, x_range, y_range) => {
  const { width, rgba } = icon
  const sum = { r: 0, g: 0, b: 0, a: 0 }
  for (let y = y_range[0]; y < y_range[1]; y += 1) {
    for (let x = x_range[0]; x < x_range[1]; x += 1) {
      const at = (y * width + x) * BPP
      const alpha = rgba[at + 3]
      sum.r += rgba[at] * alpha
      sum.g += rgba[at + 1] * alpha
      sum.b += rgba[at + 2] * alpha
      sum.a += alpha
    }
  }
  return sum
}
const write_box = (rgba, at, sum, count) => {
  if (sum.a === 0) return
  rgba[at] = Math.round(sum.r / sum.a)
  rgba[at + 1] = Math.round(sum.g / sum.a)
  rgba[at + 2] = Math.round(sum.b / sum.a)
  rgba[at + 3] = Math.round(sum.a / count)
}
export const scale_down = (icon, max = D_TARGET) => {
  if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0)) return null
  const largest = long_side(icon)
  if (largest <= max) return icon
  const width = Math.max(1, Math.round((icon.width * max) / largest))
  const height = Math.max(1, Math.round((icon.height * max) / largest))
  const rgba = new Uint8Array(width * height * BPP)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const yr = box_of(y, y + 1, icon.height, icon.height / height)
      const xr = box_of(x, x + 1, icon.width, icon.width / width)
      write_box(rgba, (y * width + x) * BPP, premultiply_sum(icon, xr, yr), (xr[1] - xr[0]) * (yr[1] - yr[0]))
    }
  }
  return { width, height, rgba }
}
export const decode_icon = (pixmaps, target = D_TARGET, options = {}) => {
  if (!(target > 0)) return null
  const icon = nearest_pixmap(pixmaps, target, options)
  return icon === null ? null : scale_down(icon, target)
}
export const tint_icon = (icon, color = [255, 255, 255]) => {
  if (icon === null || icon === undefined || !(icon.width > 0) || !(icon.height > 0)) return null
  const [red, green, blue] = color
  const rgba = new Uint8Array(icon.width * icon.height * BPP)
  for (let at = 0; at < rgba.length; at += BPP) {
    rgba[at] = red
    rgba[at + 1] = green
    rgba[at + 2] = blue
    rgba[at + 3] = icon.rgba[at + 3]
  }
  return { width: icon.width, height: icon.height, rgba }
}
