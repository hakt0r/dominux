import { copy_buffer_bytes } from './shim_buffer.js'
import { remove_property, write_property } from './xprops.js'

const encoder = new TextEncoder()
export const icon_property_bytes = (buffers) => {
  const valid = buffers.filter((b) => b?.width > 0 && b?.height > 0 && b.bytes instanceof Uint8Array)
  if (valid.length === 0) return null
  const out = new Uint8Array(valid.reduce((sum, b) => sum + 8 + b.width * b.height * 4, 0))
  const view = new DataView(out.buffer)
  let offset = 0
  for (const buffer of valid) {
    view.setUint32(offset, buffer.width, true)
    view.setUint32(offset + 4, buffer.height, true)
    offset += 8
    const stride = buffer.stride > 0 ? buffer.stride : buffer.width * 4
    for (let row = 0; row < buffer.height; row++) {
      out.set(buffer.bytes.subarray(row * stride, row * stride + buffer.width * 4), offset)
      offset += buffer.width * 4
    }
  }
  return out
}
export const apply_icon_buffers = (state, window, buffers) => {
  if (window === null || window === undefined) return null
  const bytes = icon_property_bytes(buffers)
  if (bytes === null) return remove_property(state, window, '_NET_WM_ICON')
  write_property(state, window, '_NET_WM_ICON', 'CARDINAL', 32, bytes)
  return bytes
}
export const apply_icon_name = (state, window, name) => {
  if (window === null || window === undefined) return null
  const text = String(name ?? '')
  if (text === '') return remove_property(state, window, '_NET_WM_ICON_NAME')
  return write_property(state, window, '_NET_WM_ICON_NAME', 'UTF8_STRING', 8, encoder.encode(text))
}
const icon_of = (entry) => {
  if (entry.icon === undefined || entry.icon === null) entry.icon = { name: '', buffers: new Map() }
  return entry.icon
}
export const apply_icon_name_event = (state, entry, event) => {
  const icon = icon_of(entry)
  icon.name = event.text ?? ''
  return apply_icon_name(state, entry.window, icon.name)
}
export const apply_icon_buffer_event = (state, entry, event, bytes) => {
  const icon = icon_of(entry)
  if (event.b < 0) {
    icon.buffers.clear()
    return apply_icon_buffers(state, entry.window, [])
  }
  if (!(bytes instanceof Uint8Array) || !(event.width > 0) || !(event.height > 0)) return null
  const scale = event.c > 0 ? event.c : 1
  icon.buffers.set(`${event.width}x${event.height}@${scale}`, {
    width: event.width,
    height: event.height,
    stride: event.stride > 0 ? event.stride : event.width * 4,
    scale,
    format: event.format,
    bytes,
  })
  return apply_icon_buffers(state, entry.window, [...icon.buffers.values()])
}
const read_icon_bytes = async (commands, event) => {
  if (!(event.b >= 0) || !(event.width > 0) || !(event.height > 0)) return null
  return copy_buffer_bytes(commands, event.b, event.width, event.height)
}
export const handle_icon_event = async (state, entry, commands, event) =>
  apply_icon_buffer_event(state, entry, event, await read_icon_bytes(commands, event))
