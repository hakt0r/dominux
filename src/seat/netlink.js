// netlink — NETLINK_KOBJECT_UEVENT socket plumbing and the live listener
// around the pure decode/debounce helpers in udev.js.

import {
  DEFAULT_DEBOUNCE_MS,
  NETLINK_KOBJECT_UEVENT,
  create_uevent_debouncer,
  decode_uevent,
  uevent_key,
} from './udev.js'

export {
  NETLINK_KOBJECT_UEVENT,
  DEFAULT_DEBOUNCE_MS,
  create_uevent_debouncer,
  decode_uevent,
  uevent_key,
}

export const AF_NETLINK = 16
export const SOCK_DGRAM = 2
export const SOCK_RAW = 3
export const UEVENT_GROUP = 1
export const SOCKADDR_NL_BYTES = 12
export const MSG_DONTWAIT = 0x40
export const RECV_BUFFER_BYTES = 8192
const MAX_REPORTED = 16

const the_error = (error) => error
const noop = () => {}

export const encode_sockaddr_nl = ({ pid = 0, groups = UEVENT_GROUP } = {}) => {
  const bytes = new Uint8Array(SOCKADDR_NL_BYTES)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, AF_NETLINK, true)
  view.setUint16(2, 0, true)
  view.setUint32(4, pid >>> 0, true)
  view.setUint32(8, groups >>> 0, true)
  return bytes
}

export const decode_sockaddr_nl = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < SOCKADDR_NL_BYTES) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    family: view.getUint16(0, true),
    pid: view.getUint32(4, true),
    groups: view.getUint32(8, true),
  }
}

export const is_device_uevent = (event) => {
  if (event === null || typeof event !== 'object') return false
  if (event.subsystem === 'input' || event.subsystem === 'drm') return true
  const path = String(event.devpath ?? event.devname ?? '')
  return path.includes('/input/') || path.includes('/drm/') ||
    path.startsWith('/dev/input/') || path.startsWith('/dev/dri/')
}

const report_error = (on_error, error) => {
  if (typeof on_error === 'function') on_error(error)
  return null
}

const flush_events = async (debouncer, filter, on_events, on_error, at) => {
  const due = debouncer.flush(at)
  const events = due.filter((event) => event !== null && event !== undefined && filter(event))
  if (events.length === 0 || typeof on_events !== 'function') return { ok: true, events }
  const result = await Promise.resolve().then(() => on_events(events)).catch(the_error)
  if (result instanceof Error) {
    report_error(on_error, result)
    return { ok: false, events, errors: [result.message] }
  }
  return { ok: true, events }
}

export const create_uevent_listener = ({
  transport,
  on_events = null,
  on_error = null,
  now = Date.now,
  window_ms = DEFAULT_DEBOUNCE_MS,
  max_messages = 16,
  filter = is_device_uevent,
  key_of = uevent_key,
} = {}) => {
  if (transport === null || typeof transport !== 'object' || typeof transport.open !== 'function') {
    return {
      start: async () => ({ ok: false, errors: ['uevent listener needs a transport'] }),
      pump: async () => ({ ok: false, errors: ['uevent listener has no transport'], received: 0, events: [], pending: 0 }),
      stop: async () => null,
      fd: () => -1,
      wait_ms: () => null,
    }
  }
  const debouncer = create_uevent_debouncer({ window_ms, now, key_of })
  const reported = new Set()
  let current = null
  let running = false
  const report = (error) => {
    const message = error instanceof Error ? error.message : String(error)
    if (reported.has(message)) return report_error(on_error, error)
    if (reported.size >= MAX_REPORTED) reported.delete(reported.values().next().value)
    reported.add(message)
    return report_error(on_error, error)
  }

  const start = async () => {
    if (running) return { ok: true, fd: current }
    const opened = await Promise.resolve().then(() => transport.open()).catch(the_error)
    if (opened instanceof Error || !(opened >= 0)) {
      const error = opened instanceof Error ? opened : new Error('uevent: socket failed')
      report(error)
      return { ok: false, errors: [error.message] }
    }
    const bound = typeof transport.bind === 'function'
      ? await Promise.resolve().then(() => transport.bind(opened)).catch(the_error)
      : null
    if (bound instanceof Error) {
      await Promise.resolve().then(() => transport.close(opened)).catch(noop)
      report(bound)
      return { ok: false, errors: [bound.message] }
    }
    current = opened
    running = true
    return { ok: true, fd: current }
  }

  const pump = async (at = now()) => {
    if (!running) return { ok: false, received: 0, events: [], pending: 0, errors: ['uevent listener is not running'] }
    const errors = []
    let received = 0
    for (let index = 0; index < max_messages; index += 1) {
      const bytes = await Promise.resolve().then(() => transport.recv(current)).catch(the_error)
      if (bytes instanceof Error) {
        errors.push(bytes.message)
        report(bytes)
        break
      }
      if (bytes === null || bytes === undefined) break
      received += 1
      const event = decode_uevent(bytes)
      if (event instanceof Error) {
        errors.push(event.message)
        report(event)
        continue
      }
      if (filter(event)) debouncer.push(event, at)
    }
    const flushed = await flush_events(debouncer, filter, on_events, (error) => report(error), at)
    if (!flushed.ok) errors.push(...(flushed.errors ?? []))
    return {
      ok: errors.length === 0,
      received,
      events: flushed.events,
      pending: debouncer.pending(at).length,
      ...(errors.length === 0 ? {} : { errors }),
    }
  }

  const stop = async () => {
    if (!running) return null
    running = false
    const fd = current
    current = null
    debouncer.clear()
    await Promise.resolve().then(() => transport.close(fd)).catch(noop)
    return null
  }

  const wait_ms = (at = now()) => {
    const pending = debouncer.pending(at)
    if (pending.length === 0) return null
    return Math.min(...pending.map((entry) => entry.remainingMs))
  }

  return { start, pump, stop, wait_ms, fd: () => (running ? current : -1) }
}
