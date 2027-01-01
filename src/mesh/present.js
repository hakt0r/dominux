import { attempt } from '../async.js'
import { load_shim } from '../backend/shim.js'
import { create_presenter } from '../x11p/presenter.js'
import { create_surface_bytes } from '../x11p/surface-bytes.js'
const frame_meta = (frame = {}) => (frame.metadata !== undefined ? frame.metadata : frame)
const frame_payload = (frame = {}) => (frame.payload instanceof Uint8Array ? frame.payload : new Uint8Array(0))
export const write_frame_to_surface = (surface, slot, frame) => {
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
      ? await attempt(() => state.presenter.present(frame))
      : { ok: true }
    if (shown instanceof Error) return shown
    if (shown?.ok === false) return shown
    return { ...(shown ?? {}), ok: true, ack: true, transport: state.presenter?.transport ?? state.transport }
  }
  const slot = await attempt(() => state.presenter.begin())
  if (slot instanceof Error) return slot
  const written = await write_frame_to_surface(surface, slot, frame)
  if (written instanceof Error || written?.ok === false) return written
  const shown = await attempt(() => state.presenter.present())
  if (shown instanceof Error) return shown
  if (shown === false || shown?.ok === false) {
    return shown?.ok === false ? shown : new Error('mesh presenter rejected the frame')
  }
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
    const resolved = options.shim !== undefined
      ? options.shim
      : Object.hasOwn(state.connection, 'shim')
      ? state.connection.shim
      : await attempt(load_shim)
    const shim = resolved instanceof Error ? null : resolved ?? null
    if (state.surface === null) {
      state.surface = create_surface_bytes({
        shim,
        width: options.width ?? 0,
        height: options.height ?? 0,
        slots: options.ring ?? 1,
      })
      state.owns_surface = true
    }
    const presenter = await attempt(() =>
      create_presenter({
        connection: state.connection,
        window: state.window,
        depth: state.depth,
        surface: state.surface,
        ring: options.ring ?? 1,
        transport: state.transport,
        gc: options.gc,
      })
    )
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
        await attempt(() => state.presenter.close())
      }
      if (state.owns_surface && state.surface !== null && typeof state.surface.close === 'function') {
        await attempt(() => state.surface.close())
      }
      return null
    },
  }
}
