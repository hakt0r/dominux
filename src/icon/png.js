import { crc32 } from './checksum.js'
import { inflate_zlib } from './inflate.js'
import { MAX_PIXELS, MAX_SOURCE_SIDE } from './scale.js'

const BYTES_PER_PIXEL = 4
const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const IHDR_SIZE = 13
const MAX_CHUNK_LENGTH = 0x7fffffff
const CHUNK_NAME = /^[A-Za-z]{4}$/
const CHANNELS = Object.freeze({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 })
const DEPTHS = Object.freeze({ 0: [8], 2: [8], 3: [1, 2, 4, 8], 4: [8], 6: [8] })

const bytes_of = (data) => {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string') return new TextEncoder().encode(data)
  return Uint8Array.from(data ?? [])
}

const number_or = (value, fallback) => {
  if (value === undefined || value === null) return fallback
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

const read_u32 = (bytes, at) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0

const read_u16 = (bytes, at) => (bytes[at] << 8) | bytes[at + 1]

const chunk_type_of = (bytes, at) =>
  String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3])

export const is_png = (data) => {
  const bytes = data instanceof Uint8Array ? data : bytes_of(data)
  if (bytes.length < SIGNATURE.length) return false
  for (let index = 0; index < SIGNATURE.length; index += 1) {
    if (bytes[index] !== SIGNATURE[index]) return false
  }
  return true
}

const parse_ihdr = (data, max_side, max_pixels) => {
  if (data.length !== IHDR_SIZE) return new Error('png: invalid IHDR length')
  const width = read_u32(data, 0)
  const height = read_u32(data, 4)
  if (width === 0 || height === 0) return new Error('png: zero image dimensions')
  if (width > max_side || height > max_side) return new Error('png: image dimensions exceed the side limit')
  if (width * height > max_pixels) return new Error('png: image dimensions exceed the pixel limit')
  const bit_depth = data[8]
  const color_type = data[9]
  const compression = data[10]
  const filter = data[11]
  const interlace = data[12]
  if (compression !== 0) return new Error('png: unsupported compression method')
  if (filter !== 0) return new Error('png: unsupported filter method')
  if (interlace !== 0) return new Error('png: interlaced images are not supported')
  const channels = CHANNELS[color_type]
  const depths = DEPTHS[color_type]
  if (channels === undefined) return new Error('png: unsupported color type')
  if (!depths.includes(bit_depth)) return new Error('png: unsupported bit depth for color type')
  const bits_per_pixel = channels * bit_depth
  return {
    width,
    height,
    bit_depth,
    color_type,
    row_bytes: Math.ceil((width * bits_per_pixel) / 8),
    filter_bpp: Math.max(1, Math.ceil(bits_per_pixel / 8)),
  }
}

const parse_palette = (data, header) => {
  if (data.length === 0 || data.length % 3 !== 0 || data.length > 768) {
    return new Error('png: invalid palette length')
  }
  if (header.color_type === 3 && data.length / 3 > (1 << header.bit_depth)) {
    return new Error('png: palette exceeds the bit depth')
  }
  return data
}

const parse_transparency = (data, header, palette) => {
  if (header.color_type === 0) {
    if (data.length !== 2) return new Error('png: invalid grayscale tRNS length')
    const gray = read_u16(data, 0)
    if (gray > 255) return new Error('png: grayscale tRNS value out of range')
    return { gray }
  }
  if (header.color_type === 2) {
    if (data.length !== 6) return new Error('png: invalid RGB tRNS length')
    const rgb = [read_u16(data, 0), read_u16(data, 2), read_u16(data, 4)]
    if (rgb.some((value) => value > 255)) return new Error('png: RGB tRNS value out of range')
    return { rgb }
  }
  if (header.color_type === 3) {
    if (palette === null) return new Error('png: tRNS before PLTE')
    if (data.length > palette.length / 3) return new Error('png: tRNS exceeds the palette size')
    return { alphas: Uint8Array.from(data) }
  }
  return new Error('png: tRNS is not allowed for this color type')
}

const apply_ihdr = (state, data, options) => {
  if (state.header !== null) return new Error('png: duplicate IHDR chunk')
  const header = parse_ihdr(data, options.max_side, options.max_pixels)
  if (header instanceof Error) return header
  state.header = header
  return null
}

const apply_plte = (state, data) => {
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

const apply_trns = (state, data) => {
  if (state.transparency !== null) return new Error('png: duplicate tRNS chunk')
  if (state.idat.length > 0) return new Error('png: tRNS after IDAT')
  const transparency = parse_transparency(data, state.header, state.palette)
  if (transparency instanceof Error) return transparency
  state.transparency = transparency
  return null
}

const apply_chunk = (state, type, data, options) => {
  if (state.header === null && type !== 'IHDR') return new Error('png: first chunk is not IHDR')
  if (type === 'IHDR') return apply_ihdr(state, data, options)
  if (type === 'PLTE') return apply_plte(state, data)
  if (type === 'tRNS') return apply_trns(state, data)
  if (type === 'IDAT') {
    state.idat.push(data)
    return null
  }
  if (type === 'IEND') {
    if (data.length !== 0) return new Error('png: malformed IEND chunk')
    state.iend = true
    return null
  }
  if ((type.charCodeAt(0) & 0x20) === 0) return new Error(`png: unknown critical chunk ${type}`)
  return null
}

const parse_chunks = (bytes, options) => {
  const state = { header: null, palette: null, transparency: null, idat: [], iend: false }
  let at = SIGNATURE.length
  while (at < bytes.length) {
    if (at + 12 > bytes.length) return new Error('png: truncated chunk header')
    const length = read_u32(bytes, at)
    if (length > MAX_CHUNK_LENGTH) return new Error('png: invalid chunk length')
    const end = at + 12 + length
    if (end > bytes.length) return new Error('png: truncated chunk')
    const type = chunk_type_of(bytes, at + 4)
    if (!CHUNK_NAME.test(type)) return new Error('png: invalid chunk type')
    const data = bytes.subarray(at + 8, at + 8 + length)
    if (options.check_crc) {
      const expected = read_u32(bytes, at + 8 + length)
      if (crc32(bytes, at + 4, at + 8 + length) !== expected) {
        return new Error(`png: CRC mismatch in ${type}`)
      }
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

const paeth = (left, up, upper_left) => {
  const estimate = left + up - upper_left
  const d_left = Math.abs(estimate - left)
  const d_up = Math.abs(estimate - up)
  const d_upper = Math.abs(estimate - upper_left)
  if (d_left <= d_up && d_left <= d_upper) return left
  if (d_up <= d_upper) return up
  return upper_left
}

const predictor = (filter, left, up, upper_left) => {
  if (filter === 0) return 0
  if (filter === 1) return left
  if (filter === 2) return up
  if (filter === 3) return (left + up) >> 1
  return paeth(left, up, upper_left)
}

const unfilter = (raw, header) => {
  const { height, row_bytes, filter_bpp } = header
  const out = new Uint8Array(height * row_bytes)
  for (let y = 0; y < height; y += 1) {
    const source_at = y * (row_bytes + 1)
    const filter = raw[source_at]
    if (filter > 4) return new Error('png: unsupported scanline filter')
    const target_at = y * row_bytes
    const previous_at = target_at - row_bytes
    for (let x = 0; x < row_bytes; x += 1) {
      const value = raw[source_at + 1 + x]
      const left = x >= filter_bpp ? out[target_at + x - filter_bpp] : 0
      const up = y > 0 ? out[previous_at + x] : 0
      const upper_left = y > 0 && x >= filter_bpp ? out[previous_at + x - filter_bpp] : 0
      out[target_at + x] = (value + predictor(filter, left, up, upper_left)) & 0xff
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

const fill_gray = (out, rows, header, transparency) => {
  const key = transparency === null ? -1 : transparency.gray
  for (let y = 0; y < header.height; y += 1) {
    const row = y * header.row_bytes
    const target = y * header.width
    for (let x = 0; x < header.width; x += 1) {
      const gray = rows[row + x]
      put_pixel(out, target + x, gray, gray, gray, gray === key ? 0 : 255)
    }
  }
  return null
}

const fill_rgb = (out, rows, header, transparency) => {
  const key = transparency === null ? null : transparency.rgb
  for (let y = 0; y < header.height; y += 1) {
    const row = y * header.row_bytes
    const target = y * header.width
    for (let x = 0; x < header.width; x += 1) {
      const at = row + x * 3
      const red = rows[at]
      const green = rows[at + 1]
      const blue = rows[at + 2]
      const transparent = key !== null && red === key[0] && green === key[1] && blue === key[2]
      put_pixel(out, target + x, red, green, blue, transparent ? 0 : 255)
    }
  }
  return null
}

const palette_index = (rows, row, x, bit_depth) => {
  if (bit_depth === 8) return rows[row + x]
  const bit_offset = x * bit_depth
  const byte = rows[row + (bit_offset >> 3)]
  const shift = 8 - bit_depth - (bit_offset & 7)
  return (byte >> shift) & ((1 << bit_depth) - 1)
}

const fill_palette = (out, rows, header, palette, transparency) => {
  const entries = palette.length / 3
  const alphas = transparency === null ? null : transparency.alphas
  for (let y = 0; y < header.height; y += 1) {
    const row = y * header.row_bytes
    const target = y * header.width
    for (let x = 0; x < header.width; x += 1) {
      const index = palette_index(rows, row, x, header.bit_depth)
      if (index >= entries) return new Error('png: palette index out of range')
      const source = index * 3
      const alpha = alphas !== null && index < alphas.length ? alphas[index] : 255
      put_pixel(out, target + x, palette[source], palette[source + 1], palette[source + 2], alpha)
    }
  }
  return null
}

const fill_gray_alpha = (out, rows, header) => {
  for (let y = 0; y < header.height; y += 1) {
    const row = y * header.row_bytes
    const target = y * header.width
    for (let x = 0; x < header.width; x += 1) {
      const at = row + x * 2
      const gray = rows[at]
      put_pixel(out, target + x, gray, gray, gray, rows[at + 1])
    }
  }
  return null
}

const fill_rgba = (out, rows) => {
  out.set(rows.subarray(0, out.length))
  return null
}

const fill_pixels = (out, rows, header, palette, transparency) => {
  if (header.color_type === 0) return fill_gray(out, rows, header, transparency)
  if (header.color_type === 2) return fill_rgb(out, rows, header, transparency)
  if (header.color_type === 3) return fill_palette(out, rows, header, palette, transparency)
  if (header.color_type === 4) return fill_gray_alpha(out, rows, header)
  return fill_rgba(out, rows)
}

const to_rgba = (rows, header, palette, transparency) => {
  const out = new Uint8Array(header.width * header.height * BYTES_PER_PIXEL)
  const error = fill_pixels(out, rows, header, palette, transparency)
  return error instanceof Error ? error : out
}

const concat_parts = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

const decode_pixels = (state, options) => {
  const header = state.header
  const compressed = concat_parts(state.idat)
  const expected = header.height * (header.row_bytes + 1)
  const raw = inflate_zlib(compressed, {
    max_output: expected,
    check_adler: options.check_adler !== false,
  })
  if (raw instanceof Error) return raw
  if (raw.length !== expected) return new Error('png: decompressed data size mismatch')
  const rows = unfilter(raw, header)
  if (rows instanceof Error) return rows
  return to_rgba(rows, header, state.palette, state.transparency)
}

export const decode_png = (data, options = {}) => {
  const bytes = bytes_of(data)
  if (!is_png(bytes)) return new Error('png: invalid signature')
  const max_side = number_or(options.max_side, MAX_SOURCE_SIDE)
  const max_pixels = number_or(options.max_pixels, MAX_PIXELS)
  const state = parse_chunks(bytes, {
    max_side,
    max_pixels,
    check_crc: options.check_crc !== false,
  })
  if (state instanceof Error) return state
  const pixels = decode_pixels(state, options)
  if (pixels instanceof Error) return pixels
  return { width: state.header.width, height: state.header.height, rgba: pixels }
}

export const parse_png = decode_png
