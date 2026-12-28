import { bytes_of } from './bytes.js'
const SIGNATURE_SCAN = 1024
const TEXT_PREFIX = 512
const decoder = new TextDecoder()
const XPM_HEADER = /\/\*\s*XPM\s*\*\/|\bstatic\s+(?:char|const\s+char)\s*\*[^;]*=/i
const SVG_HEADER = /<svg(?:\s|>)/i
const starts_with = (bytes, signature) =>
  bytes.length >= signature.length && signature.every((byte, i) => bytes[i] === byte)
export const sniff = (data) => {
  const bytes = bytes_of(data)
  if (bytes.length === 0) return null
  if (starts_with(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (starts_with(bytes, [0xff, 0xd8, 0xff])) return 'jpeg'
  const head = decoder.decode(bytes.subarray(0, 6))
  if (head === 'GIF87a' || head === 'GIF89a') return 'gif'
  if (starts_with(bytes, [0x42, 0x4d]) && bytes.length >= 14) return 'bmp'
  const trimmed = decoder.decode(bytes.subarray(0, Math.min(bytes.length, SIGNATURE_SCAN))).replace(/^\uFEFF/, '')
    .trimStart()
  if (XPM_HEADER.test(trimmed) || trimmed.startsWith('! XPM2') || trimmed.startsWith('! XPM1')) return 'xpm'
  if (SVG_HEADER.test(trimmed.slice(0, TEXT_PREFIX))) return 'svg'
  return null
}
export const sniff_format = sniff
