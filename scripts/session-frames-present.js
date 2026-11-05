// frames — the rig's CPU frame transport for the launcher and the tray popup.
// This shadows src/x11p/frames.js inside the generated chroot only. The real
// module uploads the frame to a venus texture and exports a dma-buf, which the
// X server cannot sample across devices, so the window stayed at its
// background. The launcher's painter, model and key handling are untouched:
// this walks the same CPU frame and sends it with PutImage, the transport the
// bar's shadow already uses.

import { create_gc, put_image, request } from 'rt:x11/wire.js'

const GET_INPUT_FOCUS = 43
const REQUEST_ROOM = 262144
const GC_OFFSET = 0x0f0000

const the_error = (error) => error

const tight_rows = (bytes, stride, width, top, rows) => {
  const row_bytes = width * 4
  const out = new Uint8Array(row_bytes * rows)
  for (let row = 0; row < rows; row++) {
    const from = (top + row) * stride
    out.set(bytes.subarray(from, from + row_bytes), row * row_bytes)
  }
  return out
}

export const create_frames = ({ connection_of, device = null } = {}) => {
  const state = { connection: null, gc: 0, window: 0 }

  const connection = async () => {
    if (state.connection !== null) return state.connection
    const linked = await connection_of().catch(the_error)
    if (linked instanceof Error) return linked
    state.connection = linked
    return linked
  }

  const warm = async () => {
    const linked = await connection()
    return linked instanceof Error ? linked : null
  }

  const gc_of = async (linked, window) => {
    if (state.gc !== 0 && state.window === window) return state.gc
    state.gc = linked.id_base | GC_OFFSET
    state.window = window
    await linked.send(create_gc(state.gc, linked.root))
    return state.gc
  }

  const present = async (frame, before = null) => {
    const linked = await connection()
    if (linked instanceof Error) return linked
    const gc = await gc_of(linked, frame.window)
    if (typeof before === 'function') await before(frame)
    const { width, height, bytes, top = 0 } = frame
    const stride = frame.stride > 0 ? frame.stride : width * 4
    if (!(width > 0) || !(height > 0) || bytes.length < stride * height) {
      return new Error('the launcher frame has an invalid geometry')
    }
    const rows = Math.max(1, Math.floor((REQUEST_ROOM - 64) / (width * 4)))
    for (let y = 0; y < height; y += rows) {
      const count = Math.min(rows, height - y)
      const band = tight_rows(bytes, stride, width, y, count)
      await linked.send(put_image({
        drawable: frame.window,
        gc,
        width,
        height: count,
        dst_y: top + y,
        depth: frame.depth,
        bytes: band,
      }))
    }
    await linked.roundtrip(request(GET_INPUT_FOCUS, 0, new Uint8Array(0)))
    return true
  }

  return {
    warm,
    present,
    close: async () => null,
  }
}
