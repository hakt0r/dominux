import { period_of } from '../../backend/vblank.js'
export const now_us = () => Date.now() * 1000
export const EXPIRY_MS = 250
export const COMPOSED_EXPIRY_MS = 1000, FENCE_WAIT_MS = 250
const MARK_EXPIRY_MS = 5000, SWEEP_MS = 1000, FENCE_POLL_MS = 4
export const MISSING = Symbol('missing-present')
export const present_lead = (period) => period
export const awaiting = (state) => state.presentAwaiting ?? (state.presentAwaiting = [])
export const composed = (state) => state.presentComposed ?? (state.presentComposed = new Map())
export const retired = (state) => state.presentRetired ?? (state.presentRetired = [])
export const present_marks = (state) => state.presentMarks ?? (state.presentMarks = new Map())
export const pending_idles = (state) => state.presentIdles ?? (state.presentIdles = [])
export const pending_flips = (state) => state.presentFlips ?? (state.presentFlips = [])
export const pending_held = (state) => state.presentHeld ?? (state.presentHeld = [])
export const selections = (state) => state.presentSelections ?? (state.presentSelections = new Map())
export const fence_waits = (state) => state.presentFences ?? (state.presentFences = [])
export const flip_driven = (state) =>
  state.backend?.nested !== true && state.backend?.headless !== true &&
  typeof state.backend?.presentScanout === 'function'
export const window_alive = (state, id) => state.resources.get(id)?.type === 'window'
export const record_alive = (state, record) =>
  window_alive(state, record.window) && state.resources.get(record.pixmap)?.type === 'pixmap'
export const contexts = (state, window, mask) => {
  let matched = null
  for (const entry of selections(state).values()) {
    if (entry.window !== window || (entry.mask & mask) === 0 || entry.client.closed === true) continue
    if (matched === null) matched = []
    matched.push(entry)
  }
  return matched ?? []
}
export const live_selection = (table, eid) => {
  const existing = table.get(eid)
  if (existing === undefined) return undefined
  if (existing.client.closed !== true) return existing
  table.delete(eid)
  return undefined
}
const sweep_marks = (state, now) => {
  const marks = present_marks(state)
  if (marks.size === 0) return null
  for (const [id, entry] of marks) {
    if (state.resources.get(id) !== entry.record || now - entry.at > MARK_EXPIRY_MS) marks.delete(id)
  }
  return null
}
const sweep_selections = (state) => {
  const table = selections(state)
  if (table.size === 0) return null
  for (const [eid, entry] of table) {
    if (entry.client.closed === true || !window_alive(state, entry.window)) table.delete(eid)
  }
  return null
}
export const sweep_present_tables = (state, now = Date.now()) => {
  if (now - (state.presentSweptAt ?? 0) < SWEEP_MS) return null
  state.presentSweptAt = now
  sweep_marks(state, now)
  sweep_selections(state)
  return null
}
const until_deadline = (entry, now) => (Number.isFinite(entry.until) ? Math.max(0, entry.until - now) : Infinity)
const since_deadline = (
  entry,
  now,
  span,
) => (Number.isFinite(entry.since) ? Math.max(0, entry.since + span - now) : Infinity)
const pending_presents_deadline = (state, now) => {
  const queue = state.presents
  if (!Array.isArray(queue) || queue.length === 0) return Infinity
  let earliest = Infinity
  for (const entry of queue) if (Number.isFinite(entry.ust)) earliest = Math.min(earliest, entry.ust)
  if (earliest === Infinity) return Infinity
  const lead = present_lead(period_of(state))
  return Math.max(0, Math.floor((earliest - lead - now * 1000) / 1000))
}
export const present_wakeup = (state, now) => {
  let next = Math.min(Infinity, pending_presents_deadline(state, now))
  if ((state.presentFences?.length ?? 0) > 0) next = Math.min(next, FENCE_POLL_MS)
  for (const list of [state.presentHeld, state.presentRetired]) {
    for (const entry of list ?? []) next = Math.min(next, until_deadline(entry, now))
  }
  for (const entry of state.presentAwaiting ?? []) next = Math.min(next, since_deadline(entry, now, EXPIRY_MS))
  for (const entries of state.presentComposed?.values?.() ?? []) {
    for (const entry of entries) next = Math.min(next, since_deadline(entry, now, COMPOSED_EXPIRY_MS))
  }
  return next
}
