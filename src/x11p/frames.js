// frames — a GPU frame canvas shared by the popup and the launcher. A two-slot
// ring of bgra8unorm textures is uploaded once per changed frame and presented
// through the shared presenter (DRI3, or PutImage where it is unavailable). A
// partial update uploads and presents only the changed row band.

import { env } from 'rt:io'

import { open_connection } from './connection.js'
import { create_presenter } from './presenter.js'

const tracing = env('DOMINUX_BAR_TRACE') === '1'
const trace = (label) => { if (tracing) console.error(`dominux frames: ${label}`) }
const FORMAT = 'bgra8unorm'
const COPY_DST = 2
const SLOTS = 2
const the_error = (error) => error

const request_device = async () => {
  if (typeof navigator === 'undefined' || navigator.gpu === undefined) {
    return new Error('navigator.gpu is not installed; the runtime needs the rt:gpu module')
  }
  const adapter = await navigator.gpu.requestAdapter().catch(the_error)
  if (adapter instanceof Error) return adapter
  if (adapter === null) return new Error('no Vulkan adapter for the popup frame')
  return adapter.requestDevice().catch(the_error)
}

const close_fd = (connection, fd) => {
  if (connection === null || connection.shim === undefined) return null
  return connection.shim.close(fd).catch(the_error)
}

export const create_frames = ({
  connection_of = open_connection,
  device = null,
  owns_connection = connection_of === open_connection,
} = {}) => {
  const state = {
    connection: null,
    device: null,
    textures: new Array(SLOTS).fill(null),
    exported: new Array(SLOTS).fill(null),
    dims: new Array(SLOTS).fill(null),
    tops: new Array(SLOTS).fill(0),
    ring: { begin: () => 0 },
    presenter: null,
    width: 0,
    height: 0,
    window: 0,
    depth: 0,
  }

  const surface = {
    get width() {
      return state.width
    },
    get height() {
      return state.height
    },
    bind_ring(ring) {
      state.ring = ring
    },
    export(slot) {
      return export_target(slot)
    },
  }

  const device_of = async () => {
    if (state.device !== null) return state.device
    if (device !== null && device !== undefined) {
      state.device = device
      return device
    }
    const created = await request_device()
    if (!(created instanceof Error)) state.device = created
    return created
  }

  const connection = async () => {
    if (state.connection !== null) return state.connection
    const linked = await connection_of().catch(the_error)
    if (!(linked instanceof Error)) state.connection = linked
    return linked
  }

  const discard = (slot) => {
    if (state.textures[slot] !== null) state.textures[slot].destroy()
    state.textures[slot] = null
    state.dims[slot] = null
    state.tops[slot] = 0
    if (state.exported[slot] !== null) close_fd(state.connection, state.exported[slot].fd)
    state.exported[slot] = null
  }

  const texture_of = async (width, height, slot) => {
    const dims = state.dims[slot]
    const held = state.textures[slot] !== null && dims !== null && dims.width === width && dims.height === height
    if (held) return state.textures[slot]
    const device = await device_of()
    if (device instanceof Error) return device
    discard(slot)
    state.textures[slot] = device.createTexture({ size: { width, height }, format: FORMAT, usage: COPY_DST })
    state.dims[slot] = { width, height }
    state.width = width
    state.height = height
    return state.textures[slot]
  }

  const export_target = async (slot) => {
    if (state.exported[slot] !== null) return state.exported[slot]
    const texture = state.textures[slot]
    if (texture === null) return new Error('the frame was presented before it was uploaded')
    trace(`export ${slot} wait`)
    const done = await state.device.queue.onSubmittedWorkDone().catch(the_error)
    if (done instanceof Error) return done
    trace(`export ${slot} dmabuf`)
    const result = await Promise.resolve().then(() => texture.exportDmabuf()).catch(the_error)
    trace(`export ${slot} done`)
    if (result instanceof Error) return result
    const dims = state.dims[slot]
    state.exported[slot] = {
      fd: result.fd,
      width: dims.width,
      height: dims.height,
      stride: Number(result.stride),
      top: state.tops[slot],
    }
    return state.exported[slot]
  }

  const presenter_of = async (window, depth) => {
    if (state.presenter !== null && state.window === window && state.depth === depth) return state.presenter
    if (state.presenter !== null) {
      await state.presenter.close().catch(the_error)
      for (let slot = 0; slot < SLOTS; slot++) {
        if (state.exported[slot] !== null) close_fd(state.connection, state.exported[slot].fd)
        state.exported[slot] = null
      }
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

  const upload = async ({ width, height, stride, bytes, top }) => {
    const slot = await state.ring.begin()
    const texture = await texture_of(width, height, slot)
    if (texture instanceof Error) return texture
    state.tops[slot] = top
    state.device.queue.writeTexture(
      { texture },
      bytes,
      { bytesPerRow: stride, rowsPerImage: height },
      { width, height },
    )
    const done = await state.device.queue.onSubmittedWorkDone().catch(the_error)
    return done instanceof Error ? done : null
  }

  const present = async (frame, before = null) => {
    trace('presenter')
    const presenter = await presenter_of(frame.window, frame.depth)
    if (presenter instanceof Error) return presenter
    trace('upload')
    const uploaded = await upload(frame)
    if (uploaded instanceof Error) return uploaded
    if (typeof before === 'function') await before(frame)
    trace('present')
    const shown = await presenter.present().catch(the_error)
    trace('presented')
    return shown
  }

  const close = async () => {
    if (state.presenter !== null) await state.presenter.close().catch(the_error)
    state.presenter = null
    for (let slot = 0; slot < SLOTS; slot += 1) {
      if (state.textures[slot] !== null) state.textures[slot].destroy()
      state.textures[slot] = null
      state.dims[slot] = null
      if (state.exported[slot] !== null) await close_fd(state.connection, state.exported[slot].fd)
      state.exported[slot] = null
    }
    const connection = state.connection
    state.connection = null
    if (owns_connection && connection !== null) {
      await Promise.resolve().then(() => connection.close?.()).catch(the_error)
    }
    state.window = 0
    state.depth = 0
    state.width = 0
    state.height = 0
  }

  return {
    warm: () => Promise.all([connection(), device_of()]).catch(the_error),
    present,
    close,
  }
}
