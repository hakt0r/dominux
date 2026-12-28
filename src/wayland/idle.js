import { noop } from '../async.js'
import { hook_flush_readbacks, hook_poll_timeout } from './display_hooks.js'
import { EVENT_TYPES } from './events.js'
import { notify_host } from './host_notify.js'
const surface_visible = (state, surface) => {
  const surfaces = state?.waylandSurfaces
  if (!(surfaces instanceof Map)) return true
  const entry = surfaces.get(surface)
  if (entry === undefined || entry.mapped === false) return false
  const window = typeof entry.window === 'object' && entry.window !== null
    ? entry.window
    : state.resources?.get?.(entry.window)
  return window === undefined || window === null || window.mapped !== false
}
export const create_idle_bridge = (state, host, options = {}) => {
  const notifications = new Map()
  const inhibitors = new Map()
  const now = options.now ?? (() => Date.now())
  let lastActivity = now()
  const call = (name, ...args) => notify_host(host, name, ...args)
  const inhibited = () => {
    for (const surface of inhibitors.values()) if (surface_visible(state, surface)) return true
    return false
  }
  const deadline_of = (
    record,
  ) => (record.idled || (record.kind === 0 && inhibited())
    ? Infinity
    : Math.max(record.base, lastActivity) + record.timeout)
  const timeout = (at = now()) => {
    let earliest = Infinity
    for (const record of notifications.values()) earliest = Math.min(earliest, deadline_of(record))
    return earliest === Infinity ? Infinity : Math.max(0, Math.ceil(earliest - at))
  }
  const pump = (at = now()) => {
    for (const record of notifications.values()) {
      if (record.idled || (record.kind === 0 && inhibited())) continue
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
  const handle = (event) => {
    if (event.type === EVENT_TYPES.IDLE_INHIBIT) {
      if (event.b < 0) inhibitors.delete(event.a)
      else inhibitors.set(event.a, event.b)
    } else if (event.type === EVENT_TYPES.IDLE_NOTIFICATION) {
      notifications.set(event.a, {
        id: event.a,
        timeout: Math.max(0, Math.trunc(event.b)),
        kind: event.c === 1 ? 1 : 0,
        idled: false,
        base: now(),
      })
    } else if (event.type === EVENT_TYPES.IDLE_NOTIFICATION_DEL) notifications.delete(event.a)
    return null
  }
  hook_poll_timeout(state, (now_ms) => timeout(Number.isFinite(now_ms) ? now_ms : now()))
  hook_flush_readbacks(state, () => pump(now()))
  return { handle, pump, timeout, note_activity, stop: noop, notifications, inhibitors, inhibited }
}
