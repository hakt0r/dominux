import { bytes_of, bytes_or_null } from './bytes.js'
import { adler32, crc32 } from './checksum.js'
const BPP = 4
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BMP_OFFSET = 14 + 108
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const BLOCK = 65535
const encoder = new TextEncoder()
const valid_icon = (icon) => {
  if (icon === null || icon === undefined || typeof icon !== 'object') return false
  const width = Math.trunc(Number(icon.width))
  const height = Math.trunc(Number(icon.height))
  const rgba = bytes_or_null(icon.rgba)
  return width > 0 && height > 0 && rgba !== null && rgba.length >= width * height * BPP
}
export const base64_encode = (value) => {
  const bytes = bytes_of(value)
  const chunks = []
  for (let at = 0; at < bytes.length; at += 3) {
    const a = bytes[at]
    const b = at + 1 < bytes.length ? bytes[at + 1] : 0
    const c = at + 2 < bytes.length ? bytes[at + 2] : 0
    const word = (a << 16) | (b << 8) | c
    chunks.push(
      ALPHABET[(word >> 18) & 63],
      ALPHABET[(word >> 12) & 63],
      at + 1 < bytes.length ? ALPHABET[(word >> 6) & 63] : '=',
      at + 2 < bytes.length ? ALPHABET[word & 63] : '=',
    )
  }
  return chunks.join('')
}
export const data_uri = (mime, value) => `data:${mime};base64,${base64_encode(value)}`
const put_u16 = (v, at, value) => v.setUint16(at, value & 0xffff, true)
const put_u32 = (v, at, value) => v.setUint32(at, value >>> 0, true)
const put_i32 = (v, at, value) => v.setInt32(at, value | 0, true)
export const encode_bmp = (icon) => {
  if (!valid_icon(icon)) return null
  const width = Math.trunc(Number(icon.width))
  const height = Math.trunc(Number(icon.height))
  const rgba = bytes_of(icon.rgba)
  const stride = width * BPP
  const image_size = stride * height
  const out = new Uint8Array(BMP_OFFSET + image_size)
  const view = new DataView(out.buffer)
  view.setUint8(0, 0x42)
  view.setUint8(1, 0x4d)
  put_u32(view, 2, BMP_OFFSET + image_size)
  put_u32(view, 10, BMP_OFFSET)
  put_u32(view, 14, 108)
  put_i32(view, 18, width)
  put_i32(view, 22, height)
  put_u16(view, 26, 1)
  put_u16(view, 28, 32)
  put_u32(view, 30, 3)
  put_u32(view, 34, image_size)
  put_u32(view, 38, 2835)
  put_u32(view, 42, 2835)
  put_u32(view, 54, 0x00ff0000)
  put_u32(view, 58, 0x0000ff00)
  put_u32(view, 62, 0x000000ff)
  put_u32(view, 66, 0xff000000)
  put_u32(view, 70, 0x73524742)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const source = ((height - 1 - y) * width + x) * BPP
      const at = BMP_OFFSET + y * stride + x * BPP
      out[at] = rgba[source + 2]
      out[at + 1] = rgba[source + 1]
      out[at + 2] = rgba[source]
      out[at + 3] = rgba[source + 3]
    }
  }
  return out
}
const put_be32 = (out, at, value) => {
  out[at] = (value >>> 24) & 0xff
  out[at + 1] = (value >>> 16) & 0xff
  out[at + 2] = (value >>> 8) & 0xff
  out[at + 3] = value & 0xff
}
const zlib_stored = (input) => {
  const blocks = Math.max(1, Math.ceil(input.length / BLOCK))
  const out = new Uint8Array(2 + blocks * 5 + input.length + 4)
  out[0] = 0x78
  out[1] = 0x01
  let at = 2
  for (let block = 0; block < blocks; block += 1) {
    const start = block * BLOCK
    const end = Math.min(input.length, start + BLOCK)
    const size = end - start
    out[at] = block === blocks - 1 ? 1 : 0
    out[at + 1] = size & 0xff
    out[at + 2] = (size >>> 8) & 0xff
    out[at + 3] = ~size & 0xff
    out[at + 4] = (~size >>> 8) & 0xff
    out.set(input.subarray(start, end), at + 5)
    at += 5 + size
  }
  put_be32(out, at, adler32(input))
  return out
}
const scanlines_of = (icon) => {
  const width = Math.trunc(Number(icon.width))
  const height = Math.trunc(Number(icon.height))
  const rgba = bytes_of(icon.rgba)
  const stride = width * BPP
  const out = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y += 1) out.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  return out
}
const chunk_of = (type, data) => {
  const name = encoder.encode(type)
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length, false)
  out.set(name, 4)
  out.set(data, 8)
  const check = new Uint8Array(4 + data.length)
  check.set(name, 0)
  check.set(data, 4)
  view.setUint32(8 + data.length, crc32(check), false)
  return out
}
const ihdr_of = (width, height) => {
  const data = new Uint8Array(13)
  const view = new DataView(data.buffer)
  view.setUint32(0, width, false)
  view.setUint32(4, height, false)
  data[8] = 8
  data[9] = 6
  return data
}
const concat = (lists) => {
  const out = new Uint8Array(lists.reduce((sum, entry) => sum + entry.length, 0))
  let at = 0
  for (const entry of lists) {
    out.set(entry, at)
    at += entry.length
  }
  return out
}
export const encode_png = (icon) => {
  if (!valid_icon(icon)) return null
  const width = Math.trunc(Number(icon.width))
  const height = Math.trunc(Number(icon.height))
  return concat([
    Uint8Array.from(PNG_SIGNATURE),
    chunk_of('IHDR', ihdr_of(width, height)),
    chunk_of('IDAT', zlib_stored(scanlines_of(icon))),
    chunk_of('IEND', new Uint8Array(0)),
  ])
}
export const bmp_data_uri = (icon) => {
  const bytes = encode_bmp(icon)
  return bytes === null ? null : data_uri('image/bmp', bytes)
}
export const png_data_uri = (icon) => {
  const bytes = encode_png(icon)
  return bytes === null ? null : data_uri('image/png', bytes)
}
export const svg_data_uri = (svg) => {
  const text = String(svg ?? '')
  return text === '' ? null : `data:image/svg+xml;base64,${base64_encode(encoder.encode(text))}`
}
export const icon_data_uri = (icon, format = 'png') => format === 'bmp' ? bmp_data_uri(icon) : png_data_uri(icon)
