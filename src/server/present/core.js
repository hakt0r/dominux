import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { PRESENT_COMPLETE_MODE, PRESENT_OPTION } from 'rt:x11/server/protocol/present.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { current_msc, period_of, vblank_ust } from '../../backend/vblank.js'
import { heads_flipping } from '../../backend/head-model.js'
import { the_error } from '../../async.js'
import { attach, can_sample, records_of } from '../present-source.js'
import { fence_done, fence_trigger, pixmap_ready, wait_dmabuf_read } from '../present-fence.js'
import { cached_image, copy_pixmap, presented_image, released, report } from './copy.js'
import { notify_idle, notify_pixmap } from './events.js'
import {
  composed as composed_at,
  painted as painted_at,
  ready as ready_at,
  report_present,
  started as started_at,
} from './latency.js'
import {
  awaiting,
  composed,
  COMPOSED_EXPIRY_MS,
  EXPIRY_MS,
  FENCE_WAIT_MS,
  fence_waits,
  flip_driven,
  live_selection,
  MISSING,
  now_us,
  pending_flips,
  pending_held,
  pending_idles,
  present_lead,
  record_alive,
  retired,
  selections,
  sweep_present_tables,
  window_alive,
} from './state.js'
const enqueue = (state, ust, task) => {
  const queue = state.presents ?? (state.presents = [])
  queue.push({ ust, task })
  install_pump(state)
  return null
}
const bind_frame = (state, index) => {
  const entries = awaiting(state)
  if (entries.length === 0) return null
  state.presentAwaiting = []
  const table = composed(state)
  for (const entry of entries) composed_at(entry.record)
  table.set(index, [...(table.get(index) ?? []), ...entries])
  return null
}
const release_source = async (state, source) => {
  for (const record of records_of(source)) {
    await trigger_fence(state, record.idleFence)
    notify_idle(state, record)
  }
  return null
}
const release_held = (state) => {
  const queue = pending_held(state)
  if (queue.length === 0) return null
  const backend = state.backend, now = Date.now(), keep = []
  for (const entry of queue) {
    const moved = (backend?.direct?.pixmap ?? 0) !== entry.pixmap
    const idle = backend?.directPending !== true && heads_flipping(backend) !== true
    if ((moved && idle) || now >= entry.until) release_source(state, entry.source).catch(report)
    else keep.push(entry)
  }
  state.presentHeld = keep
  return null
}
const retire_source = (state, source) => {
  if (source == null || source.record === null) return null
  const backend = state.backend, pending = heads_flipping(backend) === true || backend?.directPending === true
  retired(state).push({ source, wait: pending ? 2 : 1, until: Date.now() + EXPIRY_MS })
  install_pump(state)
  return null
}
const release_flipped = (state) => {
  const queue = retired(state)
  if (queue.length === 0) return null
  const keep = []
  for (const entry of queue) {
    entry.wait -= 1
    if (entry.wait > 0) keep.push(entry)
    else release_source(state, entry.source).catch(report)
  }
  state.presentRetired = keep
  return null
}
const expire_sources = (state) => {
  const now = Date.now(), keep = []
  for (const entry of retired(state)) {
    if (now < entry.until) keep.push(entry)
    else release_source(state, entry.source).catch(report)
  }
  state.presentRetired = keep
  return null
}
const expire_awaiting = (state) => {
  const now = Date.now(), keep = []
  for (const entry of awaiting(state)) {
    if (now - entry.since < EXPIRY_MS) keep.push(entry)
    else complete_present(state, entry.record, entry.mode, null, 'expired').catch(report)
  }
  state.presentAwaiting = keep
  return null
}
const expire_composed = (state) => {
  const table = composed(state)
  if (table.size === 0) return null
  const now = Date.now()
  for (const [index, entries] of table) {
    const gone = entries.filter((entry) => now - entry.since >= COMPOSED_EXPIRY_MS)
    if (gone.length === 0) continue
    const keep = entries.filter((entry) => now - entry.since < COMPOSED_EXPIRY_MS)
    if (keep.length === 0) table.delete(index)
    else table.set(index, keep)
    for (const entry of gone) complete_present(state, entry.record, entry.mode, null, 'expired').catch(report)
  }
  return null
}
const finish_frame = (state, index, msc, ust) => {
  const table = composed(state)
  const entries = table.get(index) ?? []
  table.delete(index)
  for (const entry of entries) complete_present(state, entry.record, entry.mode, { msc, ust }).catch(report)
  release_flipped(state)
  return null
}
const finish_direct = (state, record, msc, ust) => {
  if (record == null) return null
  record.directDone = true
  state.presentFlips = pending_flips(state).filter((entry) => entry.record !== record)
  complete_present(state, record, PRESENT_COMPLETE_MODE.Flip, { msc, ust }).catch(report)
  return null
}
const install_flip_hooks = (state) => {
  if (typeof state.flipDone === 'function') return null
  state.frameComposed = (target, index) => bind_frame(target, index)
  state.flipDone = (target, index, msc, ust) => finish_frame(target, index, msc, ust)
  state.directFlipDone = (target, record, msc, ust) => finish_direct(target, record, msc, ust)
  state.presentSourceGone = (target, source) => {
    release_source(target, source).catch(report)
    return null
  }
  state.presentSourceHeld = (target, source) => {
    pending_held(target).push({ source, pixmap: source?.pixmap?.id ?? 0, until: Date.now() + EXPIRY_MS * 2 })
    return null
  }
  return null
}
const install_pump = (state) => {
  install_flip_hooks(state)
  if (state.presentPump === true) return null
  state.presentPump = true
  const flush = state.flushReadbacks
  state.flushReadbacks = async (target) => {
    await pump(target)
    return flush === undefined ? null : flush(target)
  }
  return null
}
const trigger_fence = async (state, id) => {
  if (id === 0) return null
  const fence = state.resources.get(id)
  if (fence !== undefined && fence.type === 'fence') await fence_trigger(fence)
  return null
}
const paint_present = async (state, record) => {
  const window = state.resources.get(record.window), pixmap = state.resources.get(record.pixmap)
  if (window === undefined || pixmap === undefined) return MISSING
  const direct = state.backend?.presentDirect, copy_only = (record.options & PRESENT_OPTION.Copy) !== 0
  if (!copy_only && typeof direct === 'function') {
    const handled = await Promise.resolve(direct(state, window, pixmap, record)).catch(the_error)
    if (handled === true) {
      record.direct = true
      return PRESENT_COMPLETE_MODE.Flip
    }
  }
  const image = cached_image(pixmap) ?? await presented_image(state, pixmap)
  if (!record_alive(state, record)) return MISSING
  if (!copy_only && can_sample(state, window, pixmap, image, record)) {
    const previous = attach(window, pixmap, image, record)
    record.sampled = true
    mark_damage(state, record.window, 0, 0, window.width, window.height)
    if (previous !== null) retire_source(state, previous)
    return PRESENT_COMPLETE_MODE.Flip
  }
  const copied = await copy_pixmap(state, record, image)
  return copied === MISSING ? MISSING : PRESENT_COMPLETE_MODE.Copy
}
const drain_idles = async (state) => {
  const queue = pending_idles(state)
  if (queue.length === 0) return null
  const remaining = []
  for (const record of queue) {
    if (!released(state, record.pixmap)) {
      remaining.push(record)
      continue
    }
    await trigger_fence(state, record.idleFence)
    notify_idle(state, record)
  }
  state.presentIdles = remaining
  return null
}
const complete_present = async (state, record, mode, target, outcome = '') => {
  const msc = target === null ? current_msc(state, now_us()) : target.msc, ust = target === null ? now_us() : target.ust
  report_present(state, record, {
    mode: mode === PRESENT_COMPLETE_MODE.Flip ? 'flip' : 'copy',
    outcome: outcome === '' ? (target === null ? 'immediate' : 'frame') : outcome,
    target,
    msc,
    ust,
  })
  notify_pixmap(state, record, ust, msc, mode)
  await drain_idles(state)
  if (record.sampled === true) return null
  if (!released(state, record.pixmap)) {
    pending_idles(state).push(record)
    install_pump(state)
    return null
  }
  await trigger_fence(state, record.idleFence)
  notify_idle(state, record)
  return null
}
const drain_flips = async (state) => {
  const queue = pending_flips(state)
  if (queue.length === 0 || state.backend?.directPending === true || state.backend?.flipPending === true) return null
  const remaining = []
  for (const entry of queue) {
    if (
      state.backend?.directPending === true || state.backend?.flipPending === true || entry.record.directDone === true
    ) {
      remaining.push(entry)
      continue
    }
    const msc = (state.frame ?? 0) > 0 ? state.frame : current_msc(state, now_us())
    await complete_present(state, entry.record, entry.mode, { msc, ust: vblank_ust(state, msc) })
  }
  state.presentFlips = remaining
  return null
}
const direct_waiting = (state, record) => {
  const backend = state.backend
  if (backend?.directPending === true) return true
  if (backend?.flipPending !== true) return false
  return !(backend.direct?.pixmap === record.pixmap && backend.direct?.window === record.window)
}
const deliver = async (state, record, ready, target) => {
  const painted = await ready
  painted_at(record)
  if (painted === MISSING) return settle_missing(state, record)
  const mode = painted === PRESENT_COMPLETE_MODE.Flip ? PRESENT_COMPLETE_MODE.Flip : PRESENT_COMPLETE_MODE.Copy
  if (record.direct === true && mode === PRESENT_COMPLETE_MODE.Flip) {
    if (direct_waiting(state, record)) {
      pending_flips(state).push({ record, mode, target })
      install_pump(state)
      return null
    }
    return complete_present(state, record, mode, target)
  }
  if (flip_driven(state) !== true) return complete_present(state, record, mode, target)
  awaiting(state).push({ record, mode, since: Date.now() })
  install_pump(state)
  return null
}
const fence_ready = (state, id) => {
  if (!(id > 0)) return Promise.resolve(true)
  const fence = state.resources.get(id)
  return fence === undefined ? Promise.resolve(true) : fence_done(fence)
}
const present_ready = async (state, record) => {
  if (!record_alive(state, record)) return true
  if (!(await fence_ready(state, record.waitFence))) return false
  return pixmap_ready(state, state.resources.get(record.pixmap))
}
const deliver_when_ready = async (state, record, target) => {
  if (target !== null) {
    record.scheduledMsc = target.msc
    record.scheduledUst = target.ust
  }
  started_at(record, target === null ? null : (target.ust - now_us()) / 1000)
  if (await present_ready(state, record)) {
    ready_at(record)
    return deliver(state, record, paint_present(state, record).catch(report), target)
  }
  fence_waits(state).push({ record, target, until: Date.now() + FENCE_WAIT_MS })
  install_pump(state)
  return null
}
const drain_fences = async (state) => {
  const queue = fence_waits(state)
  if (queue.length === 0) return null
  const now = Date.now(), waiting = []
  for (const entry of queue) {
    const ready = await present_ready(state, entry.record)
    if (!ready && now < entry.until) {
      waiting.push(entry)
      continue
    }
    if (!ready) await wait_dmabuf_read(state, state.resources.get(entry.record.pixmap), 1000)
    ready_at(entry.record)
    await deliver(state, entry.record, paint_present(state, entry.record).catch(report), entry.target)
  }
  state.presentFences = waiting
  return null
}
const settle_missing = async (state, record) => {
  if (window_alive(state, record.window)) {
    const ust = now_us(), msc = current_msc(state, ust)
    report_present(state, record, { mode: 'copy', outcome: 'missing', target: null, msc, ust })
    notify_pixmap(state, record, ust, msc, PRESENT_COMPLETE_MODE.Copy)
  }
  await trigger_fence(state, record.idleFence)
  return null
}
const pump = async (state) => {
  sweep_present_tables(state)
  expire_awaiting(state)
  expire_composed(state)
  expire_sources(state)
  release_held(state)
  await drain_fences(state)
  await drain_flips(state)
  await drain_idles(state)
  const queue = state.presents ?? [], lead = present_lead(period_of(state)), now = now_us()
  const due = queue.filter((entry) => entry.ust - now <= lead)
  if (due.length === 0) return null
  state.presents = queue.filter((entry) => entry.ust - now > lead)
  for (const entry of due) await Promise.resolve().then(entry.task).catch(report)
  return null
}
export const select_input = (state, client, eid, window, mask) => {
  const table = selections(state)
  const existing = live_selection(table, eid)
  if (existing !== undefined && existing.client !== client) return ERROR.IDChoice
  if (existing !== undefined && existing.window !== window) return ERROR.Match
  if (mask === 0) {
    table.delete(eid)
    return null
  }
  table.set(eid, { client, eid, window, mask })
  install_pump(state)
  return null
}
export { deliver_when_ready, enqueue }
