import { dri3, present as present_wire } from 'rt:x11'
import { env } from 'rt:io'
import { load_shim } from '../backend/shim.js'
import { make_trace, tracing } from './trace.js'
import { query_extension, query_extension_reply, request, u32 } from 'rt:x11/wire.js'
import { create_putimage_presenter } from './present-putimage.js'
import { assert_replies, request_batch } from './batch.js'
import { the_error, the_null } from '../async.js'
const DRI3_NAME = 'DRI3'
export const PRESENT_NAME = 'Present'
const PIXMAP_FIRST = 4, FREE_PIXMAP = 54, DESTROY_FENCE = 17, SYNC_NAME = 'SYNC', PAGE = 4096, PROT_RW = 3
const MAP_SHARED = 1, FENCE_BYTES = 8, FENCE_ZERO = new Uint8Array(FENCE_BYTES)
const trace = make_trace('dominux present:')
let generations = 0
export const RING_DEFAULT = 2
const TRANSPORTS = new Set(['auto', 'dri3', 'putimage'])
export const present_transport = (read_env = env) => {
  const forced = read_env('DOMINUX_PRESENT')
  return TRANSPORTS.has(forced) ? forced : 'auto'
}
export const present_options = (copy) =>
  copy ? present_wire.PRESENT_OPTION.Async | present_wire.PRESENT_OPTION.Copy : present_wire.PRESENT_OPTION.Async
export const reusable = (slot, value) => slot.presented !== true || value === null || value > 0n
const shim_of = async (state) => {
  if (state.shim !== undefined) return state.shim
  if (state.shimLoading === undefined) state.shimLoading = Promise.resolve().then(load_shim).catch(the_null)
  state.shim = await state.shimLoading
  return state.shim
}
const negotiate = async (connection) => {
  trace('negotiate extensions')
  const extensions = assert_replies(await request_batch(connection, [
    query_extension(DRI3_NAME),
    query_extension(PRESENT_NAME),
    query_extension(SYNC_NAME),
  ]))
  const dri3_info = query_extension_reply(extensions[0])
  if (!dri3_info.present) throw new Error(`${DRI3_NAME} is not advertised by the X server`)
  const present_info = query_extension_reply(extensions[1])
  if (!present_info.present) throw new Error(`${PRESENT_NAME} is not advertised by the X server`)
  const sync_info = query_extension_reply(extensions[2])
  const dri3_major = dri3_info.major, present_major = present_info.major
  trace('negotiate versions')
  assert_replies(await request_batch(connection, [
    dri3.query_version(dri3_major),
    dri3.open(dri3_major, connection.root),
    present_wire.query_version(present_major),
  ]))
  return { dri3: dri3_major, present: present_major, sync: sync_info.present ? sync_info.major : null }
}
const slot_of = (state, index) => {
  if (state.slots[index] === undefined) {
    state.slots[index] = { index, buffer: null, pixmap: null, fence: null, presented: false }
  }
  return state.slots[index]
}
const fence_value = async (state, slot) => {
  if (slot.fence === null) return null
  const shim = await shim_of(state)
  if (shim === null || typeof shim.read_bytes !== 'function') return null
  const bytes = await Promise.resolve(shim.read_bytes(slot.fence.pointer, FENCE_BYTES)).catch(the_error)
  if (bytes instanceof Error || bytes.length < FENCE_BYTES) return null
  return new DataView(bytes.buffer, bytes.byteOffset, FENCE_BYTES).getBigUint64(0, true)
}
const consumed = async (state, slot) => {
  if (slot.presented !== true) return true
  const value = await fence_value(state, slot)
  if (value !== null && value > 0n && slot.signalled !== true) {
    slot.signalled = true
    if (tracing) console.error(`dominux presenter: slot ${slot.index} idle fence signalled`)
  }
  return reusable(slot, value)
}
const begin = async (state) => {
  const start = state.next
  let chosen = null
  for (let offset = 0; offset < state.ring; offset++) {
    const slot = slot_of(state, (start + offset) % state.ring)
    if (await consumed(state, slot)) {
      chosen = slot
      break
    }
  }
  if (chosen === null) {
    chosen = slot_of(state, start)
    if (tracing) console.error(`dominux presenter: all ${state.ring} slots busy; reusing slot ${chosen.index}`)
  }
  state.next = (chosen.index + 1) % state.ring
  state.pending = chosen.index
  return chosen.index
}
const open_fence = async (state, slot) => {
  if (slot.fence !== null) return slot.fence
  const shim = await shim_of(state)
  if (shim === null || typeof shim.memfd_create !== 'function') return null
  const fd = await Promise.resolve(shim.memfd_create('dominux-present', PAGE)).catch(the_error)
  if (fd instanceof Error || fd < 0) return null
  const pointer = await Promise.resolve(shim.mmap(PAGE, PROT_RW, MAP_SHARED, fd, 0)).catch(the_error)
  if (pointer instanceof Error || pointer === null) {
    await Promise.resolve(shim.close(fd)).catch(the_error)
    return null
  }
  const fence = state.id_base | (state.fence_first + slot.index)
  const packet = dri3.fence_from_fd(state.dri3, { drawable: state.window, fence, triggered: false })
  const passed = await dri3.send_with_fds(state.connection, packet, [fd]).catch(the_error)
  await Promise.resolve(shim.close(fd)).catch(the_error)
  if (passed instanceof Error) {
    await Promise.resolve(shim.munmap(pointer, PAGE)).catch(the_error)
    return null
  }
  slot.fence = { id: fence, pointer }
  return slot.fence
}
const reset_fence = async (state, slot) => {
  if (slot.fence === null) return null
  const shim = await shim_of(state)
  if (shim === null || typeof shim.write_bytes !== 'function') return null
  return Promise.resolve(shim.write_bytes(slot.fence.pointer, FENCE_ZERO)).catch(the_error)
}
const release_slot = async (state, slot) => {
  if (slot.pixmap === null) return null
  const freed = slot.pixmap
  slot.pixmap = null
  slot.buffer = null
  return state.connection.send(request(FREE_PIXMAP, 0, u32(freed))).catch(the_error)
}
const import_buffer = async (state, slot, exported) => {
  const pixmap = state.id_base | (state.pixmap_first + slot.index)
  const packet = dri3.pixmap_from_buffer(state.dri3, {
    pixmap,
    drawable: state.window,
    size: exported.stride * exported.height,
    width: exported.width,
    height: exported.height,
    stride: exported.stride,
    depth: state.depth,
    bpp: 32,
  })
  const passed = await dri3.send_with_fds(state.connection, packet, [exported.fd]).catch(the_error)
  if (passed instanceof Error) return passed
  slot.pixmap = pixmap
  return slot
}
const same_export = (left, right) =>
  left !== null && right !== null && left.fd === right.fd &&
  left.width === right.width && left.height === right.height && left.stride === right.stride
const bind_slot = async (state, slot) => {
  const exported = await state.surface.export(slot.index)
  if (exported instanceof Error) return exported
  if (same_export(slot.buffer, exported)) {
    slot.buffer = exported
    return slot
  }
  if (slot.buffer !== null) await release_slot(state, slot)
  const bound = await import_buffer(state, slot, exported)
  if (bound instanceof Error) return bound
  slot.buffer = exported
  if (state.verify !== true) return slot
  state.verify = false
  await state.connection.roundtrip(query_extension(PRESENT_NAME)).catch(the_error)
  return slot
}
const present_frame = async (state) => {
  const slot = await bind_slot(state, slot_of(state, state.pending))
  if (slot instanceof Error) return slot
  const fence = await open_fence(state, slot)
  await reset_fence(state, slot)
  state.serial = (state.serial + 1) >>> 0
  const exported = slot.buffer
  const packet = present_wire.pixmap(state.present, {
    window: state.window,
    pixmap: slot.pixmap,
    serial: state.serial,
    options: state.options,
    yOffset: exported.top ?? 0,
    idleFence: fence === null ? 0 : fence.id,
  })
  const sent = await state.connection.send(packet).catch(the_error)
  if (sent instanceof Error) return sent
  slot.presented = true
  return true
}
const destroy_fence = async (state, slot) => {
  if (slot.fence === null) return null
  const fence = slot.fence
  slot.fence = null
  const shim = await shim_of(state)
  if (shim !== null && typeof shim.munmap === 'function') {
    await Promise.resolve(shim.munmap(fence.pointer, PAGE)).catch(the_error)
  }
  if (state.sync != null) {
    await state.connection.send(request(state.sync, DESTROY_FENCE, u32(fence.id))).catch(the_error)
  }
  return null
}
export const close_slots = async (state) => {
  for (const slot of state.slots) {
    if (slot === undefined) continue
    await consumed(state, slot)
    await release_slot(state, slot)
    await destroy_fence(state, slot)
  }
  return null
}
const create_dri3_presenter = async ({ connection, window, depth = 24, surface, ring = RING_DEFAULT, copy = true }) => {
  trace(`create window=${window} depth=${depth}`)
  const majors = await negotiate(connection)
  trace('negotiated')
  const slots_count = Math.max(1, Math.floor(ring))
  const state = {
    connection,
    window,
    depth,
    dri3: majors.dri3,
    present: majors.present,
    sync: majors.sync ?? null,
    id_base: connection.id_base,
    shim: Object.hasOwn(connection, 'shim') ? connection.shim : undefined,
    surface,
    ring: slots_count,
    slots: [],
    next: 0,
    pending: 0,
    serial: 0,
    verify: surface.width > 0 ? false : true,
    pixmap_first: PIXMAP_FIRST,
    fence_first: PIXMAP_FIRST + slots_count + slots_count * generations,
    options: present_options(copy),
  }
  generations += 1
  if (surface.width > 0) {
    const bound = await bind_slot(state, slot_of(state, 0))
    if (bound instanceof Error) throw bound
    trace('verify roundtrip')
    await connection.roundtrip(query_extension(PRESENT_NAME))
    trace('verified')
  }
  const slots = {
    transport: 'dri3',
    begin: () => begin(state),
    present: () => present_frame(state),
    close: () => close_slots(state),
  }
  if (typeof surface.bind_ring === 'function') surface.bind_ring({ begin: slots.begin })
  return slots
}
export const create_presenter = async (options) => {
  const transport = options.transport ?? present_transport()
  const shared = { ...options, ring: options.ring ?? RING_DEFAULT }
  if (transport === 'putimage') return create_putimage_presenter(shared)
  const dri3_presenter = await create_dri3_presenter(shared).catch(the_error)
  if (!(dri3_presenter instanceof Error)) return dri3_presenter
  if (transport === 'dri3') return dri3_presenter
  trace(`dri3 unavailable (${dri3_presenter.message}); using putimage`)
  return create_putimage_presenter(shared)
}
