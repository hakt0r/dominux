// kms-timeout — the poll deadline for the single-head and multi-head paths,
// carrying Present wakeups, SYNC alarms and per-head flip/render timers.

import { present_lead, present_wakeup } from '../server/present.js'
import { active_heads } from './head-model.js'
import { rescan_wait } from './hotplug.js'
import { frame_period, frame_period_head } from './kms-flip.js'
import { period_of } from './vblank.js'

export const NO_DEADLINE = Infinity
export const FLIP_WAIT_FRAMES = 4
export const PRIME_POLL_MS = 1

export const sync_wait = (target, now) => {
  const deadline = target.syncDeadline
  if (deadline === undefined) return NO_DEADLINE
  return Math.max(0, Math.floor(deadline - now))
}

export const remaining = (deadline, now) => Math.max(0, (deadline ?? 0) - now)

const pointer_of = (state) => {
  const pointer = state.input?.pointer
  return pointer === undefined ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) }
}

const drawable_damage = (state) => (state.pendingDamage?.length ?? 0) > 0

const cursor_damaged = (state) => {
  const pointer = pointer_of(state)
  if (pointer === null || state.cursorVisible === false) return false
  if (state.cursor === undefined || state.cursor === null) return false
  const previous = state.backend.cursorAt ?? null
  return previous === null || previous.x !== pointer.x || previous.y !== pointer.y
}

const present_deadline = (target, now) => {
  let earliest = Infinity
  for (const entry of target.presents ?? []) earliest = Math.min(earliest, entry.ust)
  if (earliest === Infinity) return NO_DEADLINE
  const lead = present_lead(period_of(target))
  return Math.max(0, Math.floor((earliest - lead - now * 1000) / 1000))
}

const head_blocked = (head) =>
  head.flipPending === true || head.pendingFlip !== null && head.pendingFlip !== undefined ||
  head.primeAwait !== null && head.primeAwait !== undefined ||
  head.primeStaged !== null && head.primeStaged !== undefined

const multihead_timeout = (target, now) => {
  const backend = target.backend
  const presents = present_deadline(target, now)
  const sync = sync_wait(target, now)
  const wake = present_wakeup(target, now)
  const rescan = rescan_wait(target, now)
  const cap = (value) => Math.min(value, presents, sync, wake, rescan)
  const heads = active_heads(backend)
  const residualReady = (backend.residualDamage?.length ?? 0) > 0 ||
    heads.some((head) => (head.residualDamage?.length ?? 0) > 0 && head_blocked(head) !== true)
  if (residualReady) return cap(0)
  if (backend.headRenderPending === true || heads.some((head) =>
    (head.pendingFlip !== null && head.pendingFlip !== undefined) ||
    head.primeAwait !== null && head.primeAwait !== undefined)) {
    return cap(PRIME_POLL_MS)
  }
  if (heads.some((head) => head.flipPending === true)) {
    const period = Math.max(16, ...heads.map(frame_period_head))
    const next = Math.max(...heads.map((head) => head.nextFrameAt ?? 0))
    return cap(Math.max(remaining(next, now), period * FLIP_WAIT_FRAMES))
  }
  if (backend.sceneDirty === true) return cap(0)
  if (heads.length === 0) return cap(NO_DEADLINE)
  const firstPending = heads.some((head) => head.modeSet !== true || head.firstFrame === true)
  if (!firstPending && !drawable_damage(target) && !cursor_damaged(target)) return cap(NO_DEADLINE)
  const next = Math.min(...heads.map((head) => head.nextFrameAt ?? 0))
  return cap(remaining(next, now))
}

export const kms_timeout = (target, now) => {
  const backend = target.backend
  if (backend?.multihead === true) return multihead_timeout(target, now)
  const presents = present_deadline(target, now)
  const sync = sync_wait(target, now)
  const wake = present_wakeup(target, now)
  const rescan = rescan_wait(target, now)
  const cap = (value) => Math.min(value, presents, sync, wake, rescan)
  let value
  if ((backend.residualDamage?.length ?? 0) > 0) value = cap(0)
  else if (backend.primeAwait !== null && backend.primeAwait !== undefined) {
    value = cap(PRIME_POLL_MS)
  }
  else if (backend.directPending === true || backend.flipPending === true) {
    value = cap(Math.max(remaining(backend.nextFrameAt, now), frame_period(backend) * FLIP_WAIT_FRAMES))
  }
  else if (backend.sceneDirty === true) value = cap(0)
  else if (backend.outputOff === true) value = cap(NO_DEADLINE)
  else if (backend.modeSet !== true) value = cap(drawable_damage(target) ? 0 : NO_DEADLINE)
  else if (!drawable_damage(target) && !cursor_damaged(target)) value = cap(NO_DEADLINE)
  else value = cap(remaining(backend.nextFrameAt, now))
  return value
}
