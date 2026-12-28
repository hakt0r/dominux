const SIGNATURE_SCAN = 1024
const TEXT_PREFIX = 512
const decoder = new TextDecoder()

const bytes_of = (data) => {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  if (typeof data === 'string') return new TextEncoder().encode(data)
  return Uint8Array.from(data ?? [])
}

const starts_with = (bytes, signature) => {
  if (bytes.length < signature.length) return false
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false
  }
  return true
}

const starts_text = (text, prefix) => text.startsWith(prefix)

const XPM_HEADER = /\/\*\s*XPM\s*\*\/|\bstatic\s+(?:char|const\s+char)\s*\*[^;]*=/i
const SVG_HEADER = /<svg(?:\s|>)/i

const is_png = (bytes) =>
  starts_with(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

const is_jpeg = (bytes) => starts_with(bytes, [0xff, 0xd8, 0xff])

const is_gif = (bytes) => {
  const head = decoder.decode(bytes.subarray(0, 6))
  return starts_text(head, 'GIF87a') || starts_text(head, 'GIF89a')
}

const is_bmp = (bytes) => starts_with(bytes, [0x42, 0x4d])

const is_svg = (text) => SVG_HEADER.test(text)

const is_xpm = (text) =>
  XPM_HEADER.test(text) || starts_text(text, '! XPM2') || starts_text(text, '! XPM1')

export const sniff = (data) => {
  const bytes = bytes_of(data)
  if (bytes.length === 0) return null
  if (is_png(bytes)) return 'png'
  if (is_jpeg(bytes)) return 'jpeg'
  if (is_gif(bytes)) return 'gif'
  if (is_bmp(bytes) && bytes.length >= 14) return 'bmp'
  const scan = decoder.decode(bytes.subarray(0, Math.min(bytes.length, SIGNATURE_SCAN)))
  const trimmed = scan.replace(/^\uFEFF/, '').trimStart()
  if (is_xpm(trimmed)) return 'xpm'
  const prefix = trimmed.slice(0, TEXT_PREFIX)
  if (is_svg(prefix)) return 'svg'
  return null
}

export const sniff_format = sniff
export const detect_format = sniff

export const is_image = (data) => sniff(data) !== null
