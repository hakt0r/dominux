import { create_default_backend, create_icon_backend, create_stub_backend } from './backend.js'
import { sniff } from './format.js'; import { decode_png } from './png.js'
import { MAX_PIXELS, MAX_SOURCE_SIDE, scale_down } from './scale.js'; import { parse_xpm } from './xpm.js'
const MAX_INPUT_BYTES = 2 * 1024 * 1024; const MAX_SVG_BYTES = 512 * 1024; const BPP = 4
const decoder = new TextDecoder()
const bytes_of = (data) => data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data)
  : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : typeof data === 'string' ? new TextEncoder().encode(data) : Uint8Array.from(data ?? [])
const valid_icon = (icon) => icon !== null && typeof icon === 'object' && Number.isInteger(icon.width) &&
  Number.isInteger(icon.height) && icon.width > 0 && icon.height > 0 && icon.rgba instanceof Uint8Array &&
  icon.rgba.length >= icon.width * icon.height * BPP
const within_limits = (icon, side, pixels) => icon.width <= side && icon.height <= side && icon.width * icon.height <= pixels
const backend_for = (native) => native === false ? create_stub_backend()
  : native === null || native === undefined ? create_default_backend() : create_icon_backend({ native })
export const create_decoder = ({
  native = undefined, backend = null, max_side = MAX_SOURCE_SIDE, max_pixels = MAX_PIXELS,
  max_bytes = MAX_INPUT_BYTES, max_svg_bytes = MAX_SVG_BYTES,} = {}) => {
  const engine = backend ?? backend_for(native); const decode_native = async (bytes, format, options) => {
    const result = await engine.decode(bytes, { ...options, format }); if (result instanceof Error) return result
    return valid_icon(result) ? { width: result.width, height: result.height, rgba: result.rgba, format }
      : new Error('icon: decoder returned invalid pixels')}
  const decode_image = async (format, bytes, options, side, pixels) => { if (format === 'xpm') {
      const icon = parse_xpm(decoder.decode(bytes), { max_side: side, max_pixels: pixels })
      return icon === null ? new Error('icon: malformed XPM') : icon}; if (format === 'png') {
      const native = await decode_native(bytes, 'png', { ...options, max_side: side, max_pixels: pixels })
      return !(native instanceof Error) ? native
        : decode_png(bytes, { max_side: side, max_pixels: pixels, check_crc: options.check_crc })}
    return decode_native(bytes, format, { ...options, max_side: side, max_pixels: pixels })}
  const decode_bytes = async (data, options = {}) => { const bytes = bytes_of(data)
    if (bytes.length === 0) return new Error('icon: empty data'); const format = options.format ?? sniff(bytes)
    if (format === null) return new Error('icon: unknown image format'); const side = options.max_side ?? max_side
    const pixels = options.max_pixels ?? max_pixels
    const limit = format === 'svg' ? Math.min(options.max_bytes ?? max_bytes, max_svg_bytes) : options.max_bytes ?? max_bytes
    if (bytes.length > limit) return new Error(`icon: input exceeds ${limit} bytes`)
    const icon = await decode_image(format, bytes, options, side, pixels); if (icon instanceof Error) return icon
    if (!within_limits(icon, side, pixels)) return new Error('icon: decoded image exceeds limits')
    const target = Number(options.target) > 0 ? Number(options.target) : null
    const scaled = target === null ? icon : scale_down(icon, target)
    return { width: scaled.width, height: scaled.height, rgba: scaled.rgba, format }}
  return Object.freeze({ decode_bytes, decode: decode_bytes, backend: engine })}
export const decode_bytes = (data, options = {}) => create_decoder({
  native: options.native, backend: options.backend ?? null,
  max_side: options.max_side ?? MAX_SOURCE_SIDE, max_pixels: options.max_pixels ?? MAX_PIXELS,
}).decode_bytes(data, options)
