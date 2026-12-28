// present — mesh frame presentation. A CPU BGRA frame is written into a
// memfd-backed surface slot and pushed through the shared x11p presenter.
// Transport defaults to `auto`: DRI3/Present when the server advertises it,
// falling back to PutImage otherwise. Vulkan/GPU surface streaming stays on
// the source side: the app renders locally, the source reads back or imports
// the surface into BGRA tiles, and the mesh wire carries those compressed
// damage frames to the proxy; no GPU command protocol is remoted.

import { create_presenter } from '../x11p/presenter.js'
import { create_surface_bytes } from '../x11p/surface-bytes.js'

const the_error = (error) => error

const frame_meta = (frame = {}) => (frame.metadata !== undefined ? frame.metadata : frame)
const frame_payload = (frame = {}) => (frame.payload instanceof Uint8Array ? frame.payload : new Uint8Array(0))

export const write_frame_to_surface = async (surface, slot, frame) => {
  const meta = frame_meta(frame)
  const payload = frame_payload(frame)
  const rects = Array.isArray(meta.rects) && meta.rects.length > 0
    ? meta.rects
    : [{ x: 0, y: 0, w: meta.width, h: meta.height }]
  return surface.write(slot, {
    width: meta.width,
    height: meta.height,
    rects,
    payload,
    full: meta.full === true,
  })
}

const paint_with = async (state, frame) => {
  if (state.closed) return new Error('mesh presenter is closed')
  const meta = frame_meta(frame)
  const surface = state.surface
  if (surface !== null && typeof surface.resize === 'function') {
    const resized = surface.resize(meta.width, meta.height)
    if (resized instanceof Error || resized?.ok === false) return resized
  }
  if (state.presenter === null) return new Error('mesh presenter is not open')
  if (surface === null || typeof state.presenter.begin !== 'function') {
    const shown = typeof state.presenter.present === 'function'
      ? await Promise.resolve().then(() => state.presenter.present(frame)).catch(the_error)
      : { ok: true }
    if (shown instanceof Error) return shown
    if (shown?.ok === false) return shown
    return { ...(shown ?? {}), ok: true, ack: true, transport: state.presenter?.transport ?? state.transport }
  }
  const slot = await Promise.resolve().then(() => state.presenter.begin()).catch(the_error)
  if (slot instanceof Error) return slot
  const written = await write_frame_to_surface(surface, slot, frame)
  if (written instanceof Error || written?.ok === false) return written
  const shown = await Promise.resolve().then(() => state.presenter.present()).catch(the_error)
  if (shown instanceof Error) return shown
  if (shown === false || shown?.ok === false) return shown?.ok === false ? shown : new Error('mesh presenter rejected the frame')
  return { ok: true, ack: true, transport: state.presenter?.transport ?? state.transport }
}

export const create_frame_presenter = async (options = {}) => {
  const state = {
    connection: options.connection ?? null,
    window: options.window,
    depth: options.depth ?? 24,
    transport: options.transport ?? 'auto',
    surface: options.surface ?? null,
    presenter: options.presenter ?? null,
    owns_surface: options.surface === undefined || options.surface === null,
    closed: false,
  }
  if (state.presenter === null) {
    if (state.connection === null) return new Error('mesh presenter needs a connection or presenter')
    const shim = options.shim ?? state.connection.shim ?? null
    if (state.surface === null) {
      state.surface = create_surface_bytes({
        shim,
        width: options.width ?? 0,
        height: options.height ?? 0,
        slots: options.ring ?? 1,
      })
      state.owns_surface = true
    }
    const presenter = await Promise.resolve().then(() => create_presenter({
      connection: state.connection,
      window: state.window,
      depth: state.depth,
      surface: state.surface,
      ring: options.ring ?? 1,
      transport: state.transport,
      gc: options.gc,
    })).catch(the_error)
    if (presenter instanceof Error) return presenter
    if (presenter === null || presenter === undefined) return new Error('mesh presenter could not be created')
    state.presenter = presenter
  }
  return {
    transport: state.presenter?.transport ?? state.transport,
    surface: state.surface,
    presenter: state.presenter,
    paint: (frame) => paint_with(state, frame),
    present: (frame) => paint_with(state, frame),
    close: async () => {
      if (state.closed) return null
      state.closed = true
      if (state.presenter !== null && typeof state.presenter.close === 'function') {
        await Promise.resolve().then(() => state.presenter.close()).catch(the_error)
      }
      if (state.owns_surface && state.surface !== null && typeof state.surface.close === 'function') {
        await Promise.resolve().then(() => state.surface.close()).catch(the_error)
      }
      return null
    },
  }
}
