// The presentation path shared by the bar and the tray popup. Each slot of a
// ring is exported once as a dma-buf and imported by the X server with DRI3; a
// frame is sent with Present.Pixmap. A slot may be written again only after the
// idle fence the server triggers when it stops sampling it.

import { dri3, present as present_wire } from 'rt:x11'
import { env } from 'rt:io'
import { query_extension, query_extension_reply, request, u32 } from 'rt:x11/wire.js'

const DRI3_NAME = 'DRI3'
// The protocol name is `Present`; Xorg matches it case-sensitively, and our own
// server accepts both through the extension alias.
export const PRESENT_NAME = 'Present'
const PIXMAP_FIRST = 4
const FREE_PIXMAP = 54
const PAGE = 4096
const PROT_RW = 3
const MAP_SHARED = 1
const FENCE_BYTES = 8
const IDLE_POLL_MS = 4
const IDLE_LIMIT_MS = 500
const FENCE_ZERO = new Uint8Array(FENCE_BYTES)
const the_error = (error) => error
const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (label) => { if (tracing) console.error(`dominux present: ${label}`) }
const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let generations = 0

export const RING_DEFAULT = 2

export const present_options = (copy) =>
  copy ? present_wire.PRESENT_OPTION.Async | present_wire.PRESENT_OPTION.Copy : present_wire.PRESENT_OPTION.Async

export const reusable = (slot, value) => slot.presented !== true || value === null || value > 0n

const extension_major = async (connection, name) => {
  const reply = await connection.roundtrip(query_extension(name))
  const info = query_extension_reply(reply)
  if (!info.present) throw new Error(`${name} is not advertised by the X server`)
  return info.major
}

const negotiate = async (connection) => {
  trace('negotiate dri3')
  const dri3_major = await extension_major(connection, DRI3_NAME)
  trace('negotiate present')
  const present_major = await extension_major(connection, PRESENT_NAME)
  trace('negotiate dri3 version')
  await connection.roundtrip(dri3.query_version(dri3_major))
  trace('negotiate dri3 open')
  await connection.roundtrip(dri3.open(dri3_major, connection.root))
  trace('negotiate present version')
  await connection.roundtrip(present_wire.query_version(present_major))
  return { dri3: dri3_major, present: present_major }
}

const slot_of = (state, index) => {
  if (state.slots[index] === undefined) {
    state.slots[index] = { index, buffer: null, pixmap: null, fence: null, presented: false }
  }
  return state.slots[index]
}

const fence_value = async (state, slot) => {
  if (slot.fence === null || state.shim === null) return null
  const bytes = await state.shim.read_bytes(slot.fence.pointer, FENCE_BYTES).catch(the_error)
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

const wait_idle = async (state, slot) => {
  if (await consumed(state, slot)) return null
  const started = Date.now()
  const deadline = started + IDLE_LIMIT_MS
  while (Date.now() < deadline) {
    await sleep_ms(IDLE_POLL_MS)
    if (await consumed(state, slot)) {
      if (tracing && Date.now() - started > 6) {
        console.error(`dominux presenter: slot ${slot.index} waited ${Date.now() - started}ms`)
      }
      return null
    }
  }
  if (tracing) console.error(`dominux presenter: slot ${slot.index} idle fence timed out`)
  return null
}

const begin = async (state) => {
  const slot = slot_of(state, state.next)
  state.next = (state.next + 1) % state.ring
  await wait_idle(state, slot)
  state.pending = slot.index
  return slot.index
}

const open_fence = async (state, slot) => {
  if (slot.fence !== null) return slot.fence
  if (state.shim === null || typeof state.shim.memfd_create !== 'function') return null
  const fd = await state.shim.memfd_create('dominux-present', PAGE).catch(the_error)
  if (fd instanceof Error || fd < 0) return null
  const pointer = await state.shim.mmap(PAGE, PROT_RW, MAP_SHARED, fd, 0).catch(the_error)
  if (pointer instanceof Error || pointer === null) {
    await state.shim.close(fd).catch(the_error)
    return null
  }
  const fence = state.id_base | (state.fence_first + slot.index)
  const packet = dri3.fence_from_fd(state.dri3, { drawable: state.window, fence, triggered: false })
  const passed = await dri3.send_with_fds(state.connection, packet, [fd]).catch(the_error)
  await state.shim.close(fd).catch(the_error)
  if (passed instanceof Error) return null
  slot.fence = { id: fence, pointer }
  return slot.fence
}

const reset_fence = async (state, slot) => {
  if (slot.fence === null || state.shim === null) return null
  return state.shim.write_bytes(slot.fence.pointer, FENCE_ZERO).catch(the_error)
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

const bind_slot = async (state, slot) => {
  const exported = await state.surface.export(slot.index)
  if (exported instanceof Error) return exported
  if (slot.buffer === exported) return slot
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

const close_slots = async (state) => {
  for (const slot of state.slots) {
    if (slot === undefined) continue
    await wait_idle(state, slot)
    await release_slot(state, slot)
    if (slot.fence !== null && state.shim !== null) await state.shim.munmap(slot.fence.pointer, PAGE).catch(the_error)
    slot.fence = null
  }
  return null
}

export const create_presenter = async ({
  connection, window, depth = 24, surface, ring = RING_DEFAULT, copy = true,
}) => {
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
    id_base: connection.id_base,
    shim: connection.shim ?? null,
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
  if (surface.width > 0) await bind_slot(state, slot_of(state, 0))
  // The first import raises any DRI3 error asynchronously; a roundtrip here
  // turns it into a failure the caller can report instead of a blank window.
  trace('verify roundtrip')
  await connection.roundtrip(query_extension(PRESENT_NAME))
  trace('verified')
  const slots = {
    begin: () => begin(state),
    present: () => present_frame(state),
    close: () => close_slots(state),
  }
  if (typeof surface.bind_ring === 'function') surface.bind_ring({ begin: slots.begin })
  return slots
}
