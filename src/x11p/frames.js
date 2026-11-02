// frames — the popup's GPU frame. One bgra8unorm texture per size is uploaded
// from a WebKit snapshot with `queue.writeTexture`, exported once as a dma-buf
// and presented with the bar's DRI3/Present path. The caller decides whether a
// frame is new; one texture and one imported pixmap are reused until a resize.

import { connect, socket_of } from 'rt:x11'
import { env } from 'rt:io'
import { load_shim } from '../backend/shim.js'
import { create_presenter } from './presenter.js'

const FORMAT = 'bgra8unorm'
const COPY_DST = 2
const DEFAULT_SOCKET = '/tmp/.X11-unix/X1'
const the_error = (error) => error

const open_connection = async () => {
  const shim = await load_shim()
  return connect({ socket: socket_of(env('DISPLAY')) ?? DEFAULT_SOCKET, shim })
}

const request_device = async () => {
  if (typeof navigator === 'undefined' || navigator.gpu === undefined) {
    return new Error('navigator.gpu is not installed; the runtime needs the gpu feature')
  }
  const adapter = await navigator.gpu.requestAdapter().catch(the_error)
  if (adapter instanceof Error) return adapter
  if (adapter === null) return new Error('no Vulkan adapter for the popup frame')
  return adapter.requestDevice().catch(the_error)
}

export const create_frames = ({ connection_of = open_connection } = {}) => {
  const state = {
    connection: null,
    device: null,
    texture: null,
    exported: null,
    presenter: null,
    width: 0,
    height: 0,
    window: 0,
    depth: 0,
  }

  const export_target = async () => {
    if (state.exported !== null) return state.exported
    const done = await state.device.queue.onSubmittedWorkDone().catch(the_error)
    if (done instanceof Error) return done
    const result = await Promise.resolve().then(() => state.texture.exportDmabuf()).catch(the_error)
    if (result instanceof Error) return result
    state.exported = { fd: result.fd, width: state.width, height: state.height, stride: Number(result.stride) }
    return state.exported
  }

  const surface = {
    get width() {
      return state.width
    },
    get height() {
      return state.height
    },
    export: export_target,
  }

  const device_of = async () => {
    if (state.device !== null) return state.device
    const device = await request_device()
    if (!(device instanceof Error)) state.device = device
    return device
  }

  const connection = async () => {
    if (state.connection !== null) return state.connection
    const linked = await connection_of().catch(the_error)
    if (!(linked instanceof Error)) state.connection = linked
    return linked
  }

  const texture_of = async (width, height) => {
    if (state.texture !== null && state.width === width && state.height === height) return state.texture
    const device = await device_of()
    if (device instanceof Error) return device
    if (state.texture !== null) state.texture.destroy()
    state.texture = device.createTexture({ size: { width, height }, format: FORMAT, usage: COPY_DST })
    state.exported = null
    state.width = width
    state.height = height
    return state.texture
  }

  const presenter_of = async (window, depth) => {
    if (state.presenter !== null && state.window === window && state.depth === depth) return state.presenter
    if (state.presenter !== null) {
      await state.presenter.close().catch(the_error)
      state.exported = null
    }
    const linked = await connection()
    if (linked instanceof Error) return linked
    const presenter = await create_presenter({ connection: linked, window, depth, surface }).catch(the_error)
    if (presenter instanceof Error) return presenter
    state.presenter = presenter
    state.window = window
    state.depth = depth
    return presenter
  }

  const upload = async ({ width, height, stride, bytes }) => {
    const texture = await texture_of(width, height)
    if (texture instanceof Error) return texture
    state.device.queue.writeTexture(
      { texture },
      bytes,
      { bytesPerRow: stride, rowsPerImage: height },
      { width, height },
    )
    const done = await state.device.queue.onSubmittedWorkDone().catch(the_error)
    return done instanceof Error ? done : null
  }

  const present = async (frame) => {
    const uploaded = await upload(frame)
    if (uploaded instanceof Error) return uploaded
    const presenter = await presenter_of(frame.window, frame.depth)
    if (presenter instanceof Error) return presenter
    return presenter.present().catch(the_error)
  }

  return {
    warm: () => Promise.all([connection(), device_of()]).catch(the_error),
    present,
  }
}
