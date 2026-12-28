// proxy — receiving-side window proxy contract. The memory backend records
// windows and frames so session routing and acks are testable; C2 adds the
// real X11 presenter behind the same open/update/present/close calls.

import { validate_window_meta } from './protocol.js'

const the_error = (error) => error

const frame_meta = (frame = {}) => (frame.metadata !== undefined ? frame.metadata : frame)

const frame_payload = (frame = {}) => (frame.payload instanceof Uint8Array ? frame.payload : new Uint8Array(0))

const call_backend = async (backend, name, args, fallback) => {
  const fn = backend?.[name]
  if (typeof fn !== 'function') return fallback
  const result = await Promise.resolve().then(() => fn(...args)).catch(the_error)
  return result instanceof Error ? { ok: false, errors: [result.message] } : result
}

const summarize = (record) => ({
  window: record.window,
  peer: record.peer,
  title: record.meta?.title ?? '',
  geometry: record.meta?.geometry ?? null,
  override_redirect: record.meta?.override_redirect === true,
  serial: record.serial,
  frames: record.frames,
})

export const create_proxy = (options = {}) => {
  const backend = options.backend ?? null
  const proxies = new Map()

  const open = async (request = {}) => {
    if (typeof request.window !== 'string' || request.window === '') {
      return { ok: false, errors: ['proxy window id is required'] }
    }
    const meta = request.meta === undefined || request.meta === null ? null : validate_window_meta(request.meta)
    if (meta !== null && !meta.ok) return meta
    const record = { window: request.window, peer: request.peer ?? null, meta: meta?.window ?? null, serial: null, frames: 0, last_frame: null }
    proxies.set(request.window, record)
    const result = await call_backend(backend, 'open', [{ ...request, meta: record.meta }], { ok: true })
    if (result && result.ok === false) {
      proxies.delete(request.window)
      return result
    }
    return { ok: true, proxy: summarize(record) }
  }

  const update = async (request = {}) => {
    const meta = validate_window_meta(request.meta ?? request)
    if (!meta.ok) return meta
    const record = proxies.get(meta.window.window)
    if (record === undefined) return { ok: false, errors: [`proxy window not open: ${meta.window.window}`] }
    record.meta = meta.window
    const result = await call_backend(backend, 'update', [{ ...request, meta: meta.window }], { ok: true })
    return result && result.ok === false ? result : { ok: true, proxy: summarize(record) }
  }

  const present = async (frame = {}) => {
    const meta = frame_meta(frame)
    const record = proxies.get(meta.window)
    if (record === undefined) return { ok: false, errors: [`proxy window not open: ${meta.window}`] }
    const payload = frame_payload(frame)
    record.serial = meta.serial
    record.frames += 1
    record.last_frame = { width: meta.width, height: meta.height, format: meta.format, full: meta.full, rects: meta.rects, bytes: payload.length }
    const result = await call_backend(backend, 'present', [{ ...frame, metadata: meta, payload }], { ok: true, ack: true })
    if (result === null || result === undefined) return { ok: true, ack: true, window: meta.window, serial: meta.serial }
    if (result.ok === false) return result
    return { ...result, ok: true, window: meta.window, serial: meta.serial }
  }

  const close = async (request = {}) => {
    const window = typeof request === 'string' ? request : request.window
    if (typeof window !== 'string' || window === '') return { ok: false, errors: ['proxy window id is required'] }
    const existed = proxies.delete(window)
    const result = await call_backend(backend, 'close', [{ window }], { ok: true })
    if (result && result.ok === false) return result
    return { ok: true, window, closed: existed }
  }

  const get = (window) => proxies.get(window) ?? null

  return {
    open,
    update,
    present,
    close,
    get,
    backend,
    list: () => [...proxies.values()].map(summarize),
    windows: () => [...proxies.keys()].sort(),
  }
}
