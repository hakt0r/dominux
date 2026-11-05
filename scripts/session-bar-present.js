// present — the rig's transport for the bar's frames. This shadows
// src/bar/present.js inside the generated chroot only. The real presenter
// imports the wgpu texture into the X server with DRI3 as a dma-buf; this VM
// lets venus allocate that buffer but the server cannot sample a cross-device
// blob, so the window stayed at its background. The bar's renderer, model,
// layout, font and paint list are untouched: this mmaps the exported buffer
// and sends it with PutImage, exactly the CPU transport the greeter fallback
// uses.

import { create_gc, put_image, request } from 'rt:x11/wire.js'

export const BAR_RING = 4
export const BAR_PRESENT_OPTIONS = 0

const PROT_READ = 1
const MAP_SHARED = 1
const GET_INPUT_FOCUS = 43
const REQUEST_ROOM = 262144
const GC_OFFSET = 0x0f0000

const the_error = (error) => error

const begin_of = (state) => async () => {
  const slot = state.next
  state.next = (state.next + 1) % state.ring
  state.pending = slot
  return slot
}

const tight_rows = (bytes, stride, width, top, rows) => {
  const row_bytes = width * 4
  const out = new Uint8Array(row_bytes * rows)
  for (let row = 0; row < rows; row++) {
    const from = (top + row) * stride
    out.set(bytes.subarray(from, from + row_bytes), row * row_bytes)
  }
  return out
}

const present_frame = async (state) => {
  const exported = await state.surface.export(state.pending).catch(the_error)
  if (exported instanceof Error) return exported
  if (exported === null || exported === undefined) return new Error('the bar produced no exported buffer')
  if (state.shim === null || state.shim === undefined) return new Error('the connection has no native shim')
  const width = exported.width
  const height = exported.height
  const stride = exported.stride > 0 ? exported.stride : width * 4
  const size = stride * height
  const pointer = await state.shim.mmap(size, PROT_READ, MAP_SHARED, exported.fd, 0).catch(the_error)
  if (pointer instanceof Error) return pointer
  const bytes = await state.shim.read_bytes(pointer, size).catch(the_error)
  await state.shim.munmap(pointer, size).catch(the_error)
  if (bytes instanceof Error) return bytes
  const row_bytes = width * 4
  const rows = Math.max(1, Math.floor((REQUEST_ROOM - 64) / row_bytes))
  for (let y = 0; y < height; y += rows) {
    const count = Math.min(rows, height - y)
    const band = tight_rows(bytes, stride, width, y, count)
    await state.connection.send(put_image({
      drawable: state.window,
      gc: state.gc,
      width,
      height: count,
      dst_y: y,
      depth: state.depth,
      bytes: band,
    }))
  }
  await state.connection.roundtrip(request(GET_INPUT_FOCUS, 0, new Uint8Array(0)))
  return true
}

export const create_presenter = async ({
  connection,
  window,
  depth = 24,
  surface,
  ring = BAR_RING,
}) => {
  const state = {
    connection,
    window,
    depth,
    surface,
    shim: connection.shim ?? null,
    gc: connection.id_base | GC_OFFSET,
    ring: Math.max(1, Math.floor(ring)),
    next: 0,
    pending: 0,
  }
  await connection.send(create_gc(state.gc, connection.root))
  const begin = begin_of(state)
  if (typeof surface.bind_ring === 'function') surface.bind_ring({ begin })
  return {
    begin,
    present: () => present_frame(state),
    close: async () => null,
  }
}
