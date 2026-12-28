import { bytes_of } from './bytes.js'
import { crc32 } from './checksum.js'
import { inflate_zlib } from './inflate.js'
import { MAX_PIXELS, MAX_SOURCE_SIDE } from './scale.js'
const BYTES_PER_PIXEL = 4
const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CHUNK_NAME = /^[A-Za-z]{4}$/
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const DEPTHS = { 0: [8], 2: [8], 3: [1, 2, 4, 8], 4: [8], 6: [8] }
const number_or = (value, fallback) =>
  value === undefined || value === null ? fallback : Number.isFinite(Number(value)) ? Number(value) : fallback
const read_u32 = (b, at) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0
const read_u16 = (b, at) => (b[at] << 8) | b[at + 1]
const chunk_type_of = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3])
export const is_png = (data) => {
  const bytes = bytes_of(data)
  return bytes.length >= SIGNATURE.length && SIGNATURE.every((byte, i) => bytes[i] === byte)
}
const parse_ihdr = (d, max_side, max_pixels) => {
  if (d.length !== 13) return new Error('png: invalid IHDR length')
  const width = read_u32(d, 0)
  const height = read_u32(d, 4)
  const [bit_depth, color_type, compression, filter, interlace] = [d[8], d[9], d[10], d[11], d[12]]
  if (width === 0 || height === 0) return new Error('png: invalid image dimensions')
  if (width > max_side || height > max_side || width * height > max_pixels) {
    return new Error('png: image exceeds limits')
  }
  if (compression !== 0) return new Error('png: unsupported compression method')
  if (filter !== 0) return new Error('png: unsupported filter method')
  if (interlace !== 0) return new Error('png: interlaced images are not supported')
  const channels = CHANNELS[color_type]
  if (channels === undefined) return new Error('png: unsupported color type')
  if (!DEPTHS[color_type].includes(bit_depth)) return new Error('png: unsupported bit depth for color type')
  const bits = channels * bit_depth
  return {
    width,
    height,
    bit_depth,
    color_type,
    row_bytes: Math.ceil((width * bits) / 8),
    filter_bpp: Math.max(1, Math.ceil(bits / 8)),
  }
}
const parse_palette = (data, header) => {
  if (data.length === 0 || data.length % 3 !== 0 || data.length > 768) return new Error('png: invalid palette length')
  if (header.color_type === 3 && data.length / 3 > (1 << header.bit_depth)) {
    return new Error('png: palette exceeds the bit depth')
  }
  return data
}
const parse_transparency = (data, header, palette) => {
  if (header.color_type === 0) {
    if (data.length !== 2) return new Error('png: invalid grayscale tRNS length')
    const gray = read_u16(data, 0)
    return gray > 255 ? new Error('png: grayscale tRNS value out of range') : { gray }
  }
  if (header.color_type === 2) {
    if (data.length !== 6) return new Error('png: invalid RGB tRNS length')
    const rgb = [read_u16(data, 0), read_u16(data, 2), read_u16(data, 4)]
    return rgb.some((v) => v > 255) ? new Error('png: RGB tRNS value out of range') : { rgb }
  }
  if (header.color_type === 3) {
    if (palette === null) return new Error('png: tRNS before PLTE')
    if (data.length > palette.length / 3) return new Error('png: tRNS exceeds the palette size')
    return { alphas: Uint8Array.from(data) }
  }
  return new Error('png: tRNS is not allowed for this color type')
}
const apply_chunk = (state, type, data, options) => {
  if (state.header === null && type !== 'IHDR') return new Error('png: first chunk is not IHDR')
  if (type === 'IHDR') {
    if (state.header !== null) return new Error('png: duplicate IHDR chunk')
    const header = parse_ihdr(data, options.max_side, options.max_pixels)
    if (header instanceof Error) return header
    state.header = header
    return null
  }
  if (type === 'PLTE') {
    if (state.palette !== null) return new Error('png: duplicate PLTE chunk')
    if (state.idat.length > 0) return new Error('png: PLTE after IDAT')
    if (state.header.color_type === 0 || state.header.color_type === 4) {
      return new Error('png: PLTE is not allowed for grayscale images')
    }
    const palette = parse_palette(data, state.header)
    if (palette instanceof Error) return palette
    state.palette = palette
    return null
  }
  if (type === 'tRNS') {
    if (state.transparency !== null) return new Error('png: duplicate tRNS chunk')
    if (state.idat.length > 0) return new Error('png: tRNS after IDAT')
    const transparency = parse_transparency(data, state.header, state.palette)
    if (transparency instanceof Error) return transparency
    state.transparency = transparency
    return null
  }
  if (type === 'IDAT') {
    state.idat.push(data)
    return null
  }
  if (type === 'IEND') return data.length !== 0 ? new Error('png: malformed IEND chunk') : (state.iend = true, null)
  return (type.charCodeAt(0) & 0x20) === 0 ? new Error(`png: unknown critical chunk ${type}`) : null
}
const parse_chunks = (bytes, options) => {
  const state = { header: null, palette: null, transparency: null, idat: [], iend: false }
  let at = SIGNATURE.length
  while (at < bytes.length) {
    if (at + 12 > bytes.length) return new Error('png: truncated chunk header')
    const length = read_u32(bytes, at)
    if (length > 0x7fffffff) return new Error('png: invalid chunk length')
    const end = at + 12 + length
    if (end > bytes.length) return new Error('png: truncated chunk')
    const type = chunk_type_of(bytes, at + 4)
    if (!CHUNK_NAME.test(type)) return new Error('png: invalid chunk type')
    const data = bytes.subarray(at + 8, at + 8 + length)
    if (options.check_crc && read_u32(bytes, at + 8 + length) !== crc32(bytes, at + 4, at + 8 + length)) {
      return new Error(`png: CRC mismatch in ${type}`)
    }
    const error = apply_chunk(state, type, data, options)
    if (error instanceof Error) return error
    at = end
    if (state.iend) break
  }
  if (!state.iend) return new Error('png: missing IEND chunk')
  if (state.header.color_type === 3 && state.palette === null) return new Error('png: missing PLTE chunk')
  if (state.idat.length === 0) return new Error('png: missing IDAT chunk')
  return state
}
const predictor = (filter, left, up, ul) => {
  if (filter === 0) return 0
  if (filter === 1) return left
  if (filter === 2) return up
  if (filter === 3) return (left + up) >> 1
  const estimate = left + up - ul
  const dl = Math.abs(estimate - left)
  const du = Math.abs(estimate - up)
  const dul = Math.abs(estimate - ul)
  return dl <= du && dl <= dul ? left : du <= dul ? up : ul
}
const unfilter = (raw, header) => {
  const { height, row_bytes: row_bytes, filter_bpp } = header
  const out = new Uint8Array(height * row_bytes)
  for (let y = 0; y < height; y += 1) {
    const source_at = y * (row_bytes + 1)
    const filter = raw[source_at]
    if (filter > 4) return new Error('png: unsupported scanline filter')
    const target_at = y * row_bytes
    const prev = target_at - row_bytes
    for (let x = 0; x < row_bytes; x += 1) {
      const left = x >= filter_bpp ? out[target_at + x - filter_bpp] : 0
      const up = y > 0 ? out[prev + x] : 0
      const ul = y > 0 && x >= filter_bpp ? out[prev + x - filter_bpp] : 0
      out[target_at + x] = (raw[source_at + 1 + x] + predictor(filter, left, up, ul)) & 0xff
    }
  }
  return out
}
const put_pixel = (out, index, red, green, blue, alpha) => {
  const at = index * BYTES_PER_PIXEL
  out[at] = red
  out[at + 1] = green
  out[at + 2] = blue
  out[at + 3] = alpha
}
const fill_gray = (out, rows, h, transparency) => {
  const key = transparency === null ? -1 : transparency.gray
  for (let y = 0; y < h.height; y += 1) {
    for (let x = 0; x < h.width; x += 1) {
      const gray = rows[y * h.row_bytes + x]
      put_pixel(out, y * h.width + x, gray, gray, gray, gray === key ? 0 : 255)
    }
  }
  return null
}
const fill_rgb = (out, rows, h, transparency) => {
  const key = transparency === null ? null : transparency.rgb
  for (let y = 0; y < h.height; y += 1) {
    for (let x = 0; x < h.width; x += 1) {
      const at = y * h.row_bytes + x * 3
      const [red, green, blue] = [rows[at], rows[at + 1], rows[at + 2]]
      const clear = key !== null && red === key[0] && green === key[1] && blue === key[2]
      put_pixel(out, y * h.width + x, red, green, blue, clear ? 0 : 255)
    }
  }
  return null
}
const palette_index = (rows, row, x, bit_depth) =>
  bit_depth === 8
    ? rows[row + x]
    : (rows[row + ((x * bit_depth) >> 3)] >> (8 - bit_depth - ((x * bit_depth) & 7))) & ((1 << bit_depth) - 1)
const fill_palette = (out, rows, h, palette, transparency) => {
  const entries = palette.length / 3
  const alphas = transparency === null ? null : transparency.alphas
  for (let y = 0; y < h.height; y += 1) {
    for (let x = 0; x < h.width; x += 1) {
      const index = palette_index(rows, y * h.row_bytes, x, h.bit_depth)
      if (index >= entries) return new Error('png: palette index out of range')
      const source = index * 3
      put_pixel(
        out,
        y * h.width + x,
        palette[source],
        palette[source + 1],
        palette[source + 2],
        alphas !== null && index < alphas.length ? alphas[index] : 255,
      )
    }
  }
  return null
}
const fill_gray_alpha = (out, rows, h) => {
  for (let y = 0; y < h.height; y += 1) {
    for (let x = 0; x < h.width; x += 1) {
      const at = y * h.row_bytes + x * 2
      put_pixel(out, y * h.width + x, rows[at], rows[at], rows[at], rows[at + 1])
    }
  }
  return null
}
const to_rgba = (rows, header, palette, transparency) => {
  const out = new Uint8Array(header.width * header.height * BYTES_PER_PIXEL)
  let error = null
  if (header.color_type === 0) error = fill_gray(out, rows, header, transparency)
  else if (header.color_type === 2) error = fill_rgb(out, rows, header, transparency)
  else if (header.color_type === 3) error = fill_palette(out, rows, header, palette, transparency)
  else if (header.color_type === 4) error = fill_gray_alpha(out, rows, header)
  else out.set(rows.subarray(0, out.length))
  return error instanceof Error ? error : out
}
export const decode_png = (data, options = {}) => {
  const bytes = bytes_of(data)
  if (!is_png(bytes)) return new Error('png: invalid signature')
  const max_side = number_or(options.max_side, MAX_SOURCE_SIDE)
  const max_pixels = number_or(options.max_pixels, MAX_PIXELS)
  const state = parse_chunks(bytes, { max_side, max_pixels, check_crc: options.check_crc !== false })
  if (state instanceof Error) return state
  const header = state.header
  const compressed = new Uint8Array(state.idat.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of state.idat) {
    compressed.set(part, at)
    at += part.length
  }
  const expected = header.height * (header.row_bytes + 1)
  const raw = inflate_zlib(compressed, { max_output: expected, check_adler: options.check_adler !== false })
  if (raw instanceof Error) return raw
  if (raw.length !== expected) return new Error('png: decompressed data size mismatch')
  const rows = unfilter(raw, header)
  if (rows instanceof Error) return rows
  const pixels = to_rgba(rows, header, state.palette, state.transparency)
  return pixels instanceof Error ? pixels : { width: header.width, height: header.height, rgba: pixels }
}
export const parse_png = decode_png
