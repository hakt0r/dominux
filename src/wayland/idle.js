// idle — wp_idle_inhibit_v1 and ext_idle_notify_v1. Notifications run on the
// same poll deadline and flush pump as frame callbacks so an idle timer wakes
// the loop without adding a second timer source.

import { EVENT_TYPES } from './events.js'

const noop = () => {}

const record_call = (host, name, ...args) => {
  if (typeof host?.call !== 'function') return null
  const result = host.call(name, ...args)
  if (result !== null && typeof result?.catch === 'function') result.catch(noop)
  return result
}

const surface_visible = (state, surface) => {
  const surfaces = state?.waylandSurfaces
  if (!(surfaces instanceof Map)) return true
  const entry = surfaces.get(surface)
  if (entry === undefined) return false
  if (entry.mapped === false) return false
  const window = typeof entry.window === 'object' && entry.window !== null
    ? entry.window
    : state.resources?.get?.(entry.window)
  if (window !== undefined && window !== null && window.mapped === false) return false
  return true
}

export const create_idle_bridge = (state, host, options = {}) => {
  const notifications = new Map()
  const inhibitors = new Map()
  const now = options.now ?? (() => Date.now())
  let lastActivity = now()

  const call = (name, ...args) => record_call(host, name, ...args)

  const inhibited = () => {
    for (const surface of inhibitors.values()) if (surface_visible(state, surface)) return true
    return false
  }

  const deadline_of = (record) => {
    if (record.idled) return Infinity
    if (record.kind === 0 && inhibited()) return Infinity
    return Math.max(record.base, lastActivity) + record.timeout
  }

  const timeout = (at = now()) => {
    let earliest = Infinity
    for (const record of notifications.values()) {
      const deadline = deadline_of(record)
      if (deadline < earliest) earliest = deadline
    }
    if (earliest === Infinity) return Infinity
    return Math.max(0, Math.ceil(earliest - at))
  }

  const pump = (at = now()) => {
    for (const record of notifications.values()) {
      if (record.idled) continue
      if (record.kind === 0 && inhibited()) continue
      if (at < Math.max(record.base, lastActivity) + record.timeout) continue
      record.idled = true
      call('idle_notification_idled', record.id)
    }
    return null
  }

  const note_activity = (at = now()) => {
    lastActivity = at
    for (const record of notifications.values()) {
      record.base = at
      if (!record.idled) continue
      record.idled = false
      call('idle_notification_resumed', record.id)
    }
    return null
  }

  const on_inhibit = (event) => {
    if (event.b < 0) inhibitors.delete(event.a)
    else inhibitors.set(event.a, event.b)
    return null
  }

  const on_notification = (event) => {
    const at = now()
    notifications.set(event.a, {
      id: event.a,
      timeout: Math.max(0, Math.trunc(event.b)),
      kind: event.c === 1 ? 1 : 0,
      idled: false,
      base: at,
    })
    return null
  }

  const handle = (event) => {
    switch (event.type) {
      case EVENT_TYPES.IDLE_INHIBIT: return on_inhibit(event)
      case EVENT_TYPES.IDLE_NOTIFICATION: return on_notification(event)
      case EVENT_TYPES.IDLE_NOTIFICATION_DEL: {
        notifications.delete(event.a)
        return null
      }
      default: return null
    }
  }

  const install = () => {
    const display = state?.backend?.display
    if (display !== null && display !== undefined && typeof display.poll_timeout === 'function') {
      const previous = display.poll_timeout
      display.poll_timeout = (target, now_ms) => {
        const requested = previous(target, now_ms)
        const due = timeout(Number.isFinite(now_ms) ? now_ms : now())
        return Number.isFinite(requested) ? Math.min(requested, due) : due
      }
    }
    const previous = state?.flushReadbacks
    state.flushReadbacks = async (target) => {
      await pump(now())
      return typeof previous === 'function' ? previous(target) : null
    }
    return null
  }

  install()
  return { handle, pump, timeout, note_activity, stop: noop, notifications, inhibitors, inhibited }
}
