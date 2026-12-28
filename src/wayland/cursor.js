// cursor — cursor-role surfaces rendered through the server cursor path.

import { cursor_from_pixmaps, set_cursor } from '../backend/cursor.js'
import { load_shim } from '../backend/shim.js'
import { EVENT_TYPES } from './events.js'

const FULL = 255
const the_null = () => null
const the_error = (error) => error
const noop = () => {}

const SHAPE_NAMES = Object.freeze({
  1: 'default',
  2: 'default',
  3: 'help',
  4: 'pointer',
  5: 'wait',
  6: 'wait',
  7: 'cell',
  8: 'crosshair',
  9: 'text',
  10: 'vertical-text',
  11: 'alias',
  12: 'copy',
  13: 'move',
  14: 'not-allowed',
  15: 'not-allowed',
  16: 'grab',
  17: 'grab',
  18: 'e-resize',
  19: 'n-resize',
  20: 'ne-resize',
  21: 'nw-resize',
  22: 's-resize',
  23: 'se-resize',
  24: 'sw-resize',
  25: 'w-resize',
  26: 'ew-resize',
  27: 'ns-resize',
  28: 'nesw-resize',
  29: 'nwse-resize',
  30: 'col-resize',
  31: 'row-resize',
  32: 'all-scroll',
  33: 'zoom-in',
  34: 'zoom-out',
})

export const CURSOR_SHAPES = Object.freeze({ ...SHAPE_NAMES })
export const cursor_shape_name = (shape) => SHAPE_NAMES[Number(shape)] ?? null

const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
export const clamp_cursor_hotspot = (hotspot, width, height) => ({
  x: clamp(Math.trunc(Number(hotspot?.x) || 0), 0, Math.max(0, width - 1)),
  y: clamp(Math.trunc(Number(hotspot?.y) || 0), 0, Math.max(0, height - 1)),
})

const unpremultiply = (value, alpha) =>
  alpha === 0 ? 0 : Math.min(FULL, Math.round((value * FULL) / alpha))

export const straighten_bgra = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return null
  const out = new Uint8Array(bytes.length)
  for (let offset = 0; offset < bytes.length; offset += 4) {
    const alpha = bytes[offset + 3]
    out[offset] = unpremultiply(bytes[offset], alpha)
    out[offset + 1] = unpremultiply(bytes[offset + 1], alpha)
    out[offset + 2] = unpremultiply(bytes[offset + 2], alpha)
    out[offset + 3] = alpha
  }
  return out
}

export const cursor_pixels = (bytes, width, height) => ({
  type: 'cursor',
  width,
  height,
  pixels: straighten_bgra(bytes),
})

const read_buffer = async (commands, buffer, width, height) => {
  if (typeof commands?.buffer_copy !== 'function') return null
  const shim = await load_shim().catch(the_null)
  if (shim === null) return null
  const stride = width * 4
  const size = stride * height
  const destination = await shim.alloc(size).catch(the_null)
  if (destination === null) return null
  const copied = await Promise.resolve(commands.buffer_copy(buffer, destination, stride)).catch(the_error)
  const bytes = copied === 0 ? await shim.read_bytes(destination, size).catch(the_null) : null
  await shim.free(destination).catch(noop)
  return bytes
}

export const hide_wayland_cursor = (state) => {
  if (state.waylandCursor === undefined || state.waylandCursor === null) return null
  state.waylandCursor = null
  set_cursor(state, 'default')
  return null
}

export const forget_cursor_surface = (state, id) => {
  if (state.waylandCursor?.surface === id) return hide_wayland_cursor(state)
  return null
}

export const apply_wayland_cursor = async (state, entry, commands, event) => {
  if (!(event.width > 0) || !(event.height > 0)) return Promise.resolve(null)
  const bytes = await read_buffer(commands, event.b, event.width, event.height)
  if (bytes === null) return Promise.resolve(null)
  const hotspot = clamp_cursor_hotspot(entry.hotspot, event.width, event.height)
  const source = cursor_pixels(bytes, event.width, event.height)
  const image = await Promise.resolve(cursor_from_pixmaps(state, source, null, null, null,
    hotspot.x, hotspot.y)).catch(the_error)
  state.waylandCursor = { surface: entry.id, width: event.width, height: event.height, hotspot }
  return image instanceof Error ? null : image
}

const pointer_surface_of = (state) => state?.waylandSeat?.pointer_surface?.() ?? null

const custom_active = (state) => {
  const custom = state.waylandCursor ?? null
  if (custom === null) return false
  const focused = pointer_surface_of(state)
  return focused === null || focused === custom.surface
}

export const apply_cursor_shape = (state, shape) => {
  const name = cursor_shape_name(shape)
  const resolved = name ?? 'default'
  const next = { shape: name === null ? 0 : Math.trunc(shape), name: resolved }
  state.waylandCursorShape = next
  if (!custom_active(state)) set_cursor(state, resolved)
  return next
}

export const sync_wayland_cursor = (state) => {
  if (custom_active(state)) return state.waylandCursor
  const shape = state.waylandCursorShape
  if (shape !== undefined && shape !== null) set_cursor(state, shape.name)
  return state.waylandCursorShape ?? null
}

export const create_cursor_bridge = (state) => {
  const handle_shape = (event) => apply_cursor_shape(state, event.c)
  const handle = (event) => {
    if (event.type === EVENT_TYPES.CURSOR_SHAPE) return handle_shape(event)
    return null
  }
  return { handle, apply_shape: apply_cursor_shape, sync: () => sync_wayland_cursor(state) }
}
