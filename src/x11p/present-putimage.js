import { concat, create_gc, get_input_focus, i16, request, u16, u32 } from 'rt:x11/wire.js'
import { load_shim } from '../backend/shim.js'
import { the_error } from '../async.js'
const PROT_READ = 1, MAP_SHARED = 1, GC_OFFSET = 0x0d0000, PUT_IMAGE = 72, FORMAT_ZPIXMAP = 2, FREE_GC = 60
const DEFAULT_MAX_REQUEST = 65535, REQUEST_BYTES = 24, REQUEST_MARGIN = 64, MIN_ROOM = REQUEST_BYTES + 4
const put_image_request = ({ drawable, gc, width, height, dst_x, dst_y, depth, bytes }) =>
  request(
    PUT_IMAGE,
    FORMAT_ZPIXMAP,
    concat([
      u32(drawable),
      u32(gc),
      u16(width),
      u16(height),
      i16(dst_x),
      i16(dst_y),
      new Uint8Array([0, depth, 0, 0]),
      bytes,
    ]),
  )
const free_gc_request = (gc) => request(FREE_GC, 0, u32(gc))
const request_room = (connection) =>
  Math.max(MIN_ROOM, (connection.max_request ?? DEFAULT_MAX_REQUEST) * 4 - REQUEST_MARGIN)
const band_shape = (state, width) => {
  const columns = Math.min(width, Math.max(1, Math.floor(state.request_room / 4)))
  const column_bytes = columns * 4, rows = Math.max(1, Math.floor(state.request_room / column_bytes))
  return { columns, rows }
}
const tight_rows = (bytes, stride, x, columns, top, rows) => {
  const row_bytes = columns * 4
  const out = new Uint8Array(row_bytes * rows)
  for (let row = 0; row < rows; row++) {
    const from = (top + row) * stride + x * 4
    out.set(bytes.subarray(from, from + row_bytes), row * row_bytes)
  }
  return out
}
const geometry_of = (exported) => {
  const { width, height, top = 0 } = exported
  const stride = exported.stride > 0 ? exported.stride : width * 4
  if (!(width > 0) || !(height > 0)) return new Error('the surface exported an empty buffer')
  if (stride < width * 4) return new Error('the surface exported a short stride')
  return { width, height, stride, top }
}
const slot_of = (state, index) => {
  if (state.slots[index] === undefined) {
    state.slots[index] = { index, buffer: null, mapping: null }
  }
  return state.slots[index]
}
const unmap_slot = async (state, slot) => {
  if (slot.mapping === null) return null
  const { pointer, size } = slot.mapping
  slot.mapping = null
  slot.buffer = null
  return state.shim.munmap(pointer, size).catch(the_error)
}
const map_export = async (state, slot, exported, geometry) => {
  const size = geometry.stride * geometry.height
  const held = slot.mapping !== null && slot.buffer !== null &&
    slot.buffer.fd === exported.fd && slot.mapping.size === size
  if (held) {
    slot.buffer = exported
    return slot.mapping
  }
  await unmap_slot(state, slot)
  const pointer = await state.shim.mmap(size, PROT_READ, MAP_SHARED, exported.fd, 0).catch(the_error)
  if (pointer instanceof Error) return pointer
  if (pointer === null) return new Error('the exported buffer could not be mapped')
  slot.buffer = exported
  slot.mapping = { pointer, size }
  return slot.mapping
}
const send_bands = async (state, bytes, geometry) => {
  const shape = band_shape(state, geometry.width)
  for (let y = 0; y < geometry.height; y += shape.rows) {
    const count = Math.min(shape.rows, geometry.height - y)
    for (let x = 0; x < geometry.width; x += shape.columns) {
      const columns = Math.min(shape.columns, geometry.width - x)
      const sent = await state.connection.send(
        put_image_request({
          drawable: state.window,
          gc: state.gc,
          width: columns,
          height: count,
          dst_x: x,
          dst_y: geometry.top + y,
          depth: state.depth,
          bytes: tight_rows(bytes, geometry.stride, x, columns, y, count),
        }),
      ).catch(the_error)
      if (sent instanceof Error) return sent
    }
  }
  return true
}
const present_frame = async (state) => {
  const exported = await Promise.resolve().then(() => state.surface.export(state.pending)).catch(the_error)
  if (exported instanceof Error) return exported
  if (exported == null) return new Error('the surface produced no exported buffer')
  const geometry = geometry_of(exported)
  if (geometry instanceof Error) return geometry
  const slot = slot_of(state, state.pending), mapping = await map_export(state, slot, exported, geometry)
  if (mapping instanceof Error) return mapping
  const bytes = await state.shim.read_bytes(mapping.pointer, mapping.size).catch(the_error)
  if (bytes instanceof Error) return bytes
  const sent = await send_bands(state, bytes, geometry)
  if (sent instanceof Error) return sent
  if (state.verified === true) return true
  const settled = await Promise.resolve().then(() => state.connection.roundtrip(get_input_focus())).catch(the_error)
  if (settled instanceof Error) return settled
  state.verified = true
  return true
}
const begin = (state) => {
  const slot = state.next
  state.next = (state.next + 1) % state.ring
  state.pending = slot
  return slot
}
const close_slots = async (state) => {
  for (const slot of state.slots) {
    if (slot === undefined) continue
    await unmap_slot(state, slot)
  }
  if (state.gc === 0) return null
  const gc = state.gc
  state.gc = 0
  return state.connection.send(free_gc_request(gc)).catch(the_error)
}
const presenter_of = (state) => {
  const start = () => begin(state)
  if (typeof state.surface.bind_ring === 'function') state.surface.bind_ring({ begin: start })
  return { transport: 'putimage', begin: start, present: () => present_frame(state), close: () => close_slots(state) }
}
const resolve_shim = async (connection) => {
  if (Object.hasOwn(connection, 'shim')) return connection.shim
  return Promise.resolve().then(load_shim).catch(the_error)
}
export const create_putimage_presenter = async ({ connection, window, depth = 24, surface, ring = 2, gc }) => {
  const resolved = await resolve_shim(connection)
  if (resolved instanceof Error) return resolved
  const shim = resolved ?? null
  if (shim === null) return new Error('the connection has no native shim')
  const state = {
    connection,
    window,
    depth,
    surface,
    shim,
    gc: gc ?? (connection.id_base | GC_OFFSET),
    ring: Math.max(1, Math.floor(ring)),
    request_room: request_room(connection),
    slots: [],
    next: 0,
    pending: 0,
    verified: false,
  }
  const created = await connection.send(create_gc(state.gc, connection.root)).catch(the_error)
  if (created instanceof Error) return created
  return presenter_of(state)
}
