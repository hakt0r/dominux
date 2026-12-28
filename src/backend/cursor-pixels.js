const CURSOR_MIN = 64, FULL = 0xff

export const cursor_plane_size = (width, height, maxWidth = CURSOR_MIN, maxHeight = CURSOR_MIN) => {
  const limit = Math.min(maxWidth, maxHeight)
  if (!(width > 0) || !(height > 0) || limit < CURSOR_MIN) return 0
  let size = CURSOR_MIN
  while (size < width || size < height) size *= 2
  return size <= limit ? size : 0
}
const PREMULTIPLIED = new WeakMap(), premultiply = (value, alpha) => Math.round((value * alpha) / FULL)
const write_premultiplied = (out, bytes, offset) => {
  const alpha = bytes[offset + 3]
  for (let channel = 0; channel < 3; channel++) out[offset + channel] = premultiply(bytes[offset + channel], alpha)
  out[offset + 3] = alpha
}
export const premultiplied_pixels = (bytes) => {
  if (bytes == null) return null
  const cached = PREMULTIPLIED.get(bytes)
  if (cached !== undefined) return cached
  const out = new Uint8Array(bytes.length)
  for (let offset = 0; offset < bytes.length; offset += 4) write_premultiplied(out, bytes, offset)
  PREMULTIPLIED.set(bytes, out)
  return out
}
const byte = (value) => Math.max(0, Math.min(FULL, Math.round((value ?? 0) / 0x101)))
const rgb = (color) => ({ r: byte(color?.red), g: byte(color?.green), b: byte(color?.blue) })
const lit = (pixels, offset) => pixels != null && (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0
const mask_lit = (pixels, offset, depth) => {
  if (pixels == null) return false
  return depth === 32 ? pixels[offset + 3] !== 0 : (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0
}
export const ink_rows = (bytes) => {
  let ink = 0
  for (let index = 3; index < bytes.length; index += 4) if (bytes[index] !== 0) ink++
  return ink
}
const looks_straight = (pixels) => {
  if (pixels == null) return false
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] === 0 && (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0) return true
  }
  return false
}
const unpremultiply = (value, alpha) => Math.min(FULL, Math.round((value * FULL) / alpha))
const straight_pixel = (source, offset, straight) => {
  const alpha = source[offset + 3]
  if (alpha === 0) return null
  if (straight) return { b: source[offset], g: source[offset + 1], r: source[offset + 2], a: alpha }
  return {
    b: unpremultiply(source[offset], alpha),
    g: unpremultiply(source[offset + 1], alpha),
    r: unpremultiply(source[offset + 2], alpha),
    a: alpha,
  }
}
const alpha_cursor_bytes = (source, mask, width, height, straight, mask_depth) => {
  if (source == null) return null
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    if (mask !== null && !mask_lit(mask, offset, mask_depth)) continue
    const pixel = straight_pixel(source, offset, straight)
    if (pixel === null) continue
    bytes.set([pixel.b, pixel.g, pixel.r, pixel.a], offset)
  }
  return bytes
}
const masked_cursor_bytes = (source, mask, width, height, fore, back, full_color, mask_depth) => {
  if (source === null && mask === null) return null
  const bytes = new Uint8Array(width * height * 4), foreground = rgb(fore), background = rgb(back)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    const covered = mask !== null
      ? mask_lit(mask, offset, mask_depth)
      : source !== null && (lit(source, offset) || source[offset + 3] > 0)
    if (!covered) continue
    const shape = source !== null && lit(source, offset) ? foreground : background
    const color = full_color && source !== null
      ? { b: source[offset], g: source[offset + 1], r: source[offset + 2] }
      : shape
    bytes.set([color.b, color.g, color.r, FULL], offset)
  }
  return bytes
}
export const cursor_bytes = (source, mask, width, height, fore, back, depth, mask_depth) => {
  const straight = looks_straight(source)
  return (mask === null ? depth >= 24 : depth >= 32)
    ? alpha_cursor_bytes(source, mask, width, height, straight, mask_depth)
    : masked_cursor_bytes(source, mask, width, height, fore, back, depth >= 24, mask_depth)
}
