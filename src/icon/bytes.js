const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const bytes_of = (data) =>
  data instanceof Uint8Array
    ? data
    : data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : typeof data === 'string'
    ? encoder.encode(data)
    : Uint8Array.from(data ?? [])
export const bytes_or_null = (data) =>
  data instanceof Uint8Array
    ? data
    : data instanceof ArrayBuffer
    ? new Uint8Array(data)
    : ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : Array.isArray(data)
    ? Uint8Array.from(data)
    : typeof data === 'string'
    ? encoder.encode(data)
    : null
export const decode_text = (data) =>
  typeof data === 'string'
    ? data
    : data instanceof Uint8Array
    ? decoder.decode(data)
    : data instanceof ArrayBuffer
    ? decoder.decode(new Uint8Array(data))
    : String(data ?? '')
export const valid_rgba_icon = (icon) =>
  icon !== null && icon !== undefined && typeof icon === 'object' &&
  Number.isInteger(icon.width) && Number.isInteger(icon.height) && icon.width > 0 && icon.height > 0 &&
  icon.rgba instanceof Uint8Array && icon.rgba.length >= icon.width * icon.height * 4
export const release_bytes = (bytes) => {
  if (typeof bytes?.release === 'function') bytes.release()
}
