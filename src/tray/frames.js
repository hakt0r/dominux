// frames — the native side of the popup's frame pipe. The shim owns one
// accepted WebKit snapshot at a time; this module owns the transfer buffer, the
// metadata read-back and the "one upload per snapshot" rule, and hands the
// pixels to the shared GPU presenter.

import { env } from 'rt:io'
import { create_frames } from '../x11p/frames.js'
import { open_connection } from '../x11p/connection.js'

const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (label) => { if (tracing) console.error(`dominux pipe: ${label}`) }
const META_BYTES = 28
const the_error = (error) => error

const word = (view, index) => view.getInt32(index * 4, true)

const read_meta = (bytes) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    width: word(view, 0),
    height: word(view, 1),
    stride: word(view, 2),
    depth: word(view, 3),
    seq: view.getUint32(16, true),
    top: word(view, 5),
  }
}

const frame_of = (meta, bytes) => {
  if (!(meta.window > 0)) return new Error('the popup frame named no window')
  if (!(meta.width > 0) || !(meta.height > 0) || meta.stride < meta.width * 4) {
    return new Error('the popup frame was reported with an invalid geometry')
  }
  if (bytes.length < meta.stride * meta.height) return new Error('the popup frame arrived truncated')
  return { ...meta, bytes }
}

export const create_frame_pipe = ({
  native, shim_of, frames = null, device = null,
  connection_of = open_connection, frames_of = create_frames,
}) => {
  const target = frames ?? frames_of({ device, connection_of })
  const state = { block: null, capacity: 0, meta: null, seq: -1 }

  const block_of = async (shim, bytes) => {
    if (state.block !== null && state.capacity >= bytes) return state.block
    if (state.block !== null) await shim.free(state.block).catch(the_error)
    state.capacity = bytes
    state.block = await shim.alloc(bytes)
    return state.block
  }

  const read = async (message) => {
    trace('read shim')
    const shim = await shim_of()
    const wanted = Number(message.stride) * Number(message.height)
    if (!(wanted > 0)) return new Error('the popup reported a frame without pixels')
    trace(`read block ${wanted}`)
    const block = await block_of(shim, wanted)
    if (state.meta === null) state.meta = await shim.alloc(META_BYTES)
    trace('read frame')
    const count = Number(await native.frame(block, state.capacity, state.meta))
    trace(`read frame ${count}`)
    if (!(count > 0)) return new Error('the popup has no frame to copy')
    const meta = read_meta(await shim.read_bytes(state.meta, META_BYTES))
    trace('read meta')
    const bytes = await shim.read_bytes(block, count)
    trace('read bytes')
    return frame_of({ ...meta, window: Number(message.window) }, bytes)
  }

  const deliver = async (message, before = null) => {
    const frame = await read(message).catch(the_error)
    if (frame instanceof Error) return frame
    if (frame.seq === state.seq) return null
    const shown = await target.present(frame, before)
    if (!(shown instanceof Error)) state.seq = frame.seq
    return shown
  }

  const close = async () => {
    if (state.block !== null || state.meta !== null) {
      const shim = await shim_of().catch(the_error)
      if (!(shim instanceof Error)) {
        if (state.block !== null) await shim.free(state.block).catch(the_error)
        if (state.meta !== null) await shim.free(state.meta).catch(the_error)
      }
    }
    state.block = null
    state.meta = null
    state.capacity = 0
    state.seq = -1
    if (typeof target.close === 'function') await Promise.resolve().then(() => target.close()).catch(the_error)
    return null
  }

  return {
    warm: () => target.warm(),
    deliver,
    reset: () => (state.seq = -1),
    close,
  }
}
