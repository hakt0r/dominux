import { create_default_backend, create_icon_backend, create_stub_backend } from './backend.js'
import { sniff } from './format.js'
import { decode_png } from './png.js'
import { MAX_PIXELS, MAX_SOURCE_SIDE, scale_down } from './scale.js'
import { parse_xpm } from './xpm.js'

const MAX_INPUT_BYTES = 2 * 1024 * 1024
const MAX_SVG_BYTES = 512 * 1024
const BYTES_PER_PIXEL = 4
const decoder = new TextDecoder()

const bytes_of = (data) => {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string') return new TextEncoder().encode(data)
  return Uint8Array.from(data ?? [])
}

const valid_icon = (icon) =>
  icon !== null && typeof icon === 'object' &&
  Number.isInteger(icon.width) && Number.isInteger(icon.height) &&
  icon.width > 0 && icon.height > 0 &&
  icon.rgba instanceof Uint8Array && icon.rgba.length >= icon.width * icon.height * BYTES_PER_PIXEL

const within_limits = (icon, max_side, max_pixels) =>
  icon.width <= max_side && icon.height <= max_side && icon.width * icon.height <= max_pixels

const input_limit = (format, max_bytes, max_svg_bytes) =>
  format === 'svg' ? Math.min(max_bytes, max_svg_bytes) : max_bytes

const too_large = (bytes, limit) =>
  bytes.length > limit ? new Error(`icon: input exceeds ${limit} bytes`) : null

const decode_xpm = (bytes, max_side, max_pixels) => {
  const icon = parse_xpm(decoder.decode(bytes), { max_side, max_pixels })
  return icon === null ? new Error('icon: malformed XPM') : icon
}

const backend_for = (native) => {
  if (native === false) return create_stub_backend()
  if (native === null || native === undefined) return create_default_backend()
  return create_icon_backend({ native })
}

export const create_decoder = ({
  native = undefined,
  backend = null,
  max_side = MAX_SOURCE_SIDE,
  max_pixels = MAX_PIXELS,
  max_bytes = MAX_INPUT_BYTES,
  max_svg_bytes = MAX_SVG_BYTES,
} = {}) => {
  const engine = backend ?? backend_for(native)

  const decode_native = async (bytes, format, options) => {
    const result = await engine.decode(bytes, { ...options, format })
    if (result instanceof Error) return result
    if (!valid_icon(result)) return new Error('icon: decoder returned invalid pixels')
    return { width: result.width, height: result.height, rgba: result.rgba, format }
  }

  const decode_png_fallback = async (bytes, options, side, pixels) => {
    const native = await decode_native(bytes, 'png', { ...options, max_side: side, max_pixels: pixels })
    if (!(native instanceof Error)) return native
    return decode_png(bytes, { max_side: side, max_pixels: pixels, check_crc: options.check_crc })
  }

  const decode_image = async (format, bytes, options, side, pixels) => {
    if (format === 'xpm') return decode_xpm(bytes, side, pixels)
    if (format === 'png') return decode_png_fallback(bytes, options, side, pixels)
    return decode_native(bytes, format, { ...options, max_side: side, max_pixels: pixels })
  }

  const decode_bytes = async (data, options = {}) => {
    const bytes = bytes_of(data)
    if (bytes.length === 0) return new Error('icon: empty data')
    const format = options.format ?? sniff(bytes)
    if (format === null) return new Error('icon: unknown image format')
    const side = options.max_side ?? max_side
    const pixels = options.max_pixels ?? max_pixels
    const over = too_large(bytes, input_limit(format, options.max_bytes ?? max_bytes, max_svg_bytes))
    if (over !== null) return over
    const icon = await decode_image(format, bytes, options, side, pixels)
    if (icon instanceof Error) return icon
    if (!within_limits(icon, side, pixels)) return new Error('icon: decoded image exceeds limits')
    const target = Number(options.target) > 0 ? Number(options.target) : null
    const scaled = target === null ? icon : scale_down(icon, target)
    return { width: scaled.width, height: scaled.height, rgba: scaled.rgba, format }
  }

  return Object.freeze({ decode_bytes, decode: decode_bytes, backend: engine })
}

export const decode_bytes = (data, options = {}) =>
  create_decoder({
    native: options.native,
    backend: options.backend ?? null,
    max_side: options.max_side ?? MAX_SOURCE_SIDE,
    max_pixels: options.max_pixels ?? MAX_PIXELS,
  }).decode_bytes(data, options)

export const decode_icon_bytes = decode_bytes
