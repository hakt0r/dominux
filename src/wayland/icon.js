// icon — xdg_toplevel_icon_v1 pixel buffers become _NET_WM_ICON CARDINAL data.
// The host already normalises wl_shm pixels to ARGB8888 rows; decoding only
// drops stride padding and prefixes each image with its dimensions.

import { change_property, delete_property } from 'rt:x11/server/properties.js'
import { notify_property } from 'rt:x11/server/events.js'
import { load_shim } from '../backend/shim.js'

const the_null = () => null
const the_error = (error) => error

const property_of = (state, window, name, type, format, data) => {
  const atom = state.atoms.intern(name)
  change_property(state, window, atom, state.atoms.intern(type), format, data, 0)
  notify_property(state, window, atom, state.time, false)
  return data
}

const delete_prop = (state, window, name) => {
  const atom = state.atoms.intern(name)
  delete_property(window, atom)
  notify_property(state, window, atom, state.time, true)
  return null
}

const buffer_size = (buffer) => 8 + buffer.width * buffer.height * 4

export const icon_property_bytes = (buffers) => {
  const valid = buffers.filter((buffer) => (buffer?.width > 0) && (buffer?.height > 0) && buffer.bytes instanceof Uint8Array)
  if (valid.length === 0) return null
  const total = valid.reduce((sum, buffer) => sum + buffer_size(buffer), 0)
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  let offset = 0
  for (const buffer of valid) {
    view.setUint32(offset, buffer.width, true)
    view.setUint32(offset + 4, buffer.height, true)
    offset += 8
    const stride = buffer.stride > 0 ? buffer.stride : buffer.width * 4
    for (let row = 0; row < buffer.height; row++) {
      const start = row * stride
      out.set(buffer.bytes.subarray(start, start + buffer.width * 4), offset)
      offset += buffer.width * 4
    }
  }
  return out
}

export const apply_icon_buffers = (state, window, buffers) => {
  if (window === null || window === undefined) return null
  const bytes = icon_property_bytes(buffers)
  if (bytes === null) return delete_prop(state, window, '_NET_WM_ICON')
  property_of(state, window, '_NET_WM_ICON', 'CARDINAL', 32, bytes)
  return bytes
}

export const apply_icon_name = (state, window, name) => {
  if (window === null || window === undefined) return null
  const text = String(name ?? '')
  if (text === '') return delete_prop(state, window, '_NET_WM_ICON_NAME')
  return property_of(state, window, '_NET_WM_ICON_NAME', 'UTF8_STRING', 8, new TextEncoder().encode(text))
}

export const icon_of = (entry) => {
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
  const key = `${event.width}x${event.height}@${event.c > 0 ? event.c : 1}`
  icon.buffers.set(key, {
    width: event.width,
    height: event.height,
    stride: event.stride > 0 ? event.stride : event.width * 4,
    scale: event.c > 0 ? event.c : 1,
    format: event.format,
    bytes,
  })
  return apply_icon_buffers(state, entry.window, [...icon.buffers.values()])
}

export const read_icon_bytes = async (commands, event) => {
  if (typeof commands?.buffer_copy !== 'function') return null
  if (!(event.b >= 0) || !(event.width > 0) || !(event.height > 0)) return null
  const shim = await load_shim().catch(the_null)
  if (shim === null) return null
  const stride = event.width * 4
  const size = stride * event.height
  const pointer = await shim.alloc(size).catch(the_null)
  if (pointer === null) return null
  const copied = await Promise.resolve(commands.buffer_copy(event.b, pointer, stride)).catch(the_error)
  const bytes = copied === 0 ? await shim.read_bytes(pointer, size).catch(the_null) : null
  await shim.free(pointer).catch(() => null)
  return bytes
}

export const handle_icon_event = async (state, entry, commands, event) => {
  const bytes = await read_icon_bytes(commands, event)
  return apply_icon_buffer_event(state, entry, event, bytes)
}
