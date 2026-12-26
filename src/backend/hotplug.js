// hotplug — per-card debounced rescan scheduling for DRM hotplug events.
// A hotplug debounces briefly, schedules one settle retry, and falls back to
// the periodic rescan when no events are pending.

export const HOTPLUG_DEBOUNCE_MS = 80
export const HOTPLUG_RETRY_MS = 350
export const RESCAN_FALLBACK_MS = 5000

const schedule_of = (backend) => {
  if (backend === null || backend === undefined) return null
  if (backend.hotplugSchedule instanceof Map) return backend.hotplugSchedule
  const schedule = new Map()
  backend.hotplugSchedule = schedule
  return schedule
}

export const schedule_hotplug = (backend, cardIndex, now = Date.now()) => {
  const schedule = schedule_of(backend)
  if (schedule === null) return null
  const entry = { dueAt: now + HOTPLUG_DEBOUNCE_MS, retryAt: null, retries: 0 }
  schedule.set(cardIndex, entry)
  return entry
}

export const hotplug_pending = (backend) =>
  backend?.hotplugSchedule instanceof Map && backend.hotplugSchedule.size > 0

export const due_hotplug = (backend, now) => {
  if (!(backend?.hotplugSchedule instanceof Map)) return []
  const due = []
  for (const [cardIndex, entry] of backend.hotplugSchedule) {
    if (entry.dueAt !== null && entry.dueAt !== undefined && entry.dueAt <= now) {
      due.push({ cardIndex, kind: 'debounce' })
      continue
    }
    if (entry.retryAt !== null && entry.retryAt !== undefined && entry.retryAt <= now) {
      due.push({ cardIndex, kind: 'retry' })
    }
  }
  return due.sort((left, right) => left.cardIndex - right.cardIndex)
}

export const advance_hotplug = (backend, entry, now) => {
  if (!(backend?.hotplugSchedule instanceof Map)) return null
  const current = backend.hotplugSchedule.get(entry.cardIndex)
  if (current === undefined) return null
  if (entry.kind === 'debounce') {
    current.dueAt = null
    current.retryAt = now + HOTPLUG_RETRY_MS
    current.retries = 1
    return current
  }
  backend.hotplugSchedule.delete(entry.cardIndex)
  return current
}

export const hotplug_wait = (backend, now) => {
  if (!(backend?.hotplugSchedule instanceof Map)) return Infinity
  let earliest = Infinity
  for (const entry of backend.hotplugSchedule.values()) {
    for (const at of [entry.dueAt, entry.retryAt]) {
      if (at !== null && at !== undefined) earliest = Math.min(earliest, at)
    }
  }
  return earliest === Infinity ? Infinity : Math.max(0, earliest - now)
}

export const rescan_wait = (state, now) => {
  const wait = hotplug_wait(state?.backend, now)
  if (hotplug_pending(state?.backend)) return wait
  if (!Number.isFinite(state?.randrRescanAt)) return wait
  return Math.min(wait, Math.max(0, state.randrRescanAt + RESCAN_FALLBACK_MS - now))
}
