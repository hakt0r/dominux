import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { PRESENT_EVENT_MASK, PRESENT_COMPLETE_KIND, PRESENT_COMPLETE_MODE, PRESENT_OPTION, present_event_writer,
} from 'rt:x11/server/protocol/present.js'
import { image as paint_image, renderer_of } from './render_ops.js'
import { image_for_pixmap } from './drawables.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { align_msc, current_msc, period_of, vblank_ust } from '../backend/vblank.js'
import { heads_flipping } from '../backend/head-model.js'
import { with_pin } from '../backend/pixmap.js'
import { fence_done, fence_trigger, pixmap_ready, wait_dmabuf_read } from './present-fence.js'
import { attach, can_sample, records_of } from './present-source.js'
const the_null = () => null, the_error = (error) => error, now_us = () => Date.now() * 1000, EXPIRY_MS = 250
const COMPOSED_EXPIRY_MS = 1000, MARK_EXPIRY_MS = 5000, SWEEP_MS = 1000, FENCE_POLL_MS = 4, FENCE_WAIT_MS = 250
const MISSING = Symbol('missing-present'), awaiting = (state) => state.presentAwaiting ?? (state.presentAwaiting = [])
const composed = (state) => state.presentComposed ?? (state.presentComposed = new Map())
const retired = (state) => state.presentRetired ?? (state.presentRetired = [])
const present_marks = (state) => state.presentMarks ?? (state.presentMarks = new Map())
const pending_idles = (state) => state.presentIdles ?? (state.presentIdles = [])
const pending_flips = (state) => state.presentFlips ?? (state.presentFlips = [])
const pending_held = (state) => state.presentHeld ?? (state.presentHeld = [])
const selections = (state) => state.presentSelections ?? (state.presentSelections = new Map())
const fence_waits = (state) => state.presentFences ?? (state.presentFences = [])
const flip_driven = (state) =>
  state.backend?.nested !== true && state.backend?.headless !== true && typeof state.backend?.presentScanout === 'function'
const report = (error) => { console.error('dominux: present failed:', error?.stack ?? error)
  return error}
export { current_msc, vblank_ust }
const resolve_target = (state, record, mark) => { const now = current_msc(state, now_us())
  const wanted = record.targetMsc > 0 ? record.targetMsc : now + 1
  const msc = align_msc(Math.max(wanted, now + 1, mark + 1), record.divisor ?? 0, record.remainder ?? 0)
  return { msc, ust: vblank_ust(state, msc) }}
const schedule = (state, record) => { const marks = present_marks(state)
  const target = resolve_target(state, record, marks.get(record.window)?.msc ?? 0)
  marks.set(record.window, { msc: target.msc, at: Date.now(), record: state.resources.get(record.window) })
  return target}
const enqueue = (state, ust, task) => { const queue = state.presents ?? (state.presents = [])
  queue.push({ ust, task })
  install_pump(state)
  return null}
const install_pump = (state) => { install_flip_hooks(state)
  if (state.presentPump === true) return null
  state.presentPump = true
  const flush = state.flushReadbacks
  state.flushReadbacks = async (target) => { await pump(target)
    return flush === undefined ? null : flush(target)}
  return null}
export const present_lead = (period) => period >> 1
const bind_frame = (state, index) => { const entries = awaiting(state)
  if (entries.length === 0) return null
  state.presentAwaiting = []
  const table = composed(state)
  table.set(index, [...(table.get(index) ?? []), ...entries])
  return null}
const release_source = async (state, source) => { for (const record of records_of(source)) {
    await trigger_fence(state, record.idleFence)
    notify_idle(state, record)}
  return null}
const release_held = (state) => { const queue = pending_held(state)
  if (queue.length === 0) return null
  const backend = state.backend, now = Date.now(), keep = []
  for (const entry of queue) { const moved = (backend?.direct?.pixmap ?? 0) !== entry.pixmap
    const idle = backend?.directPending !== true && heads_flipping(backend) !== true
    if ((moved && idle) || now >= entry.until) release_source(state, entry.source).catch(report)
    else keep.push(entry)}
  state.presentHeld = keep
  return null}
const retire_source = (state, source) => { if (source == null || source.record === null) return null
  const backend = state.backend, pending = heads_flipping(backend) === true || backend?.directPending === true
  retired(state).push({ source, wait: pending ? 2 : 1, until: Date.now() + EXPIRY_MS })
  install_flip_hooks(state)
  return null}
const release_flipped = (state) => { const queue = retired(state)
  if (queue.length === 0) return null
  const keep = []
  for (const entry of queue) { entry.wait -= 1
    if (entry.wait > 0) keep.push(entry)
    else release_source(state, entry.source).catch(report)}
  state.presentRetired = keep
  return null}
const expire_sources = (state) => { const now = Date.now(), keep = []
  for (const entry of retired(state)) { if (now < entry.until) keep.push(entry)
    else release_source(state, entry.source).catch(report)}
  state.presentRetired = keep
  return null}
const expire_awaiting = (state) => { const now = Date.now(), keep = []
  for (const entry of awaiting(state)) { if (now - entry.since < EXPIRY_MS) keep.push(entry)
    else complete_present(state, entry.record, entry.mode, null).catch(report)}
  state.presentAwaiting = keep
  return null}
const expire_composed = (state) => { const table = composed(state)
  if (table.size === 0) return null
  const now = Date.now()
  for (const [index, entries] of table) {
    const gone = entries.filter((entry) => now - entry.since >= COMPOSED_EXPIRY_MS)
    if (gone.length === 0) continue
    const keep = entries.filter((entry) => now - entry.since < COMPOSED_EXPIRY_MS)
    if (keep.length === 0) table.delete(index)
    else table.set(index, keep)
    for (const entry of gone) complete_present(state, entry.record, entry.mode, null).catch(report)}
  return null}
const finish_frame = (state, index, msc, ust) => { const table = composed(state)
  const entries = table.get(index) ?? []
  table.delete(index)
  for (const entry of entries) complete_present(state, entry.record, entry.mode, { msc, ust }).catch(report)
  release_flipped(state)
  return null}
const finish_direct = (state, record, msc, ust) => { if (record == null) return null
  record.directDone = true
  state.presentFlips = pending_flips(state).filter((entry) => entry.record !== record)
  complete_present(state, record, PRESENT_COMPLETE_MODE.Flip, { msc, ust }).catch(report)
  return null}
const install_flip_hooks = (state) => { if (typeof state.flipDone === 'function') return null
  state.frameComposed = (target, index) => bind_frame(target, index)
  state.flipDone = (target, index, msc, ust) => finish_frame(target, index, msc, ust)
  state.directFlipDone = (target, record, msc, ust) => finish_direct(target, record, msc, ust)
  state.presentSourceGone = (target, source) => { release_source(target, source).catch(report)
    return null}
  state.presentSourceHeld = (target, source) => {
    pending_held(target).push({ source, pixmap: source?.pixmap?.id ?? 0, until: Date.now() + EXPIRY_MS * 2 })
    return null}
  return null}
const sweep_marks = (state, now) => { const marks = present_marks(state)
  if (marks.size === 0) return null
  for (const [id, entry] of marks) {
    if (state.resources.get(id) !== entry.record || now - entry.at > MARK_EXPIRY_MS) marks.delete(id)}
  return null}
const sweep_selections = (state) => { const table = selections(state)
  if (table.size === 0) return null
  for (const [eid, entry] of table) {
    if (entry.client.closed === true || !window_alive(state, entry.window)) table.delete(eid)}
  return null}
export const sweep_present_tables = (state, now = Date.now()) => {
  if (now - (state.presentSweptAt ?? 0) < SWEEP_MS) return null
  state.presentSweptAt = now
  sweep_marks(state, now)
  sweep_selections(state)
  return null}
const live_selection = (table, eid) => { const existing = table.get(eid)
  if (existing === undefined) return undefined
  if (existing.client.closed !== true) return existing
  table.delete(eid)
  return undefined}
export const select_input = (state, client, eid, window, mask) => { const table = selections(state)
  const existing = live_selection(table, eid)
  if (existing !== undefined && existing.client !== client) return ERROR.IDChoice
  if (existing !== undefined && existing.window !== window) return ERROR.Match
  if (mask === 0) { table.delete(eid)
    return null}
  table.set(eid, { client, eid, window, mask })
  install_pump(state)
  return null}
const contexts = (state, window, mask) => { let matched = null
  for (const entry of selections(state).values()) {
    if (entry.window !== window || (entry.mask & mask) === 0 || entry.client.closed === true) continue
    if (matched === null) matched = []
    matched.push(entry)}
  return matched ?? []}
const present_major = (state) => state.byName?.get('PRESENT')?.major ?? 0
const events_of = (client) =>
  client.presentEvents ?? (client.presentEvents = present_event_writer({ little: client.little }))
const notify_complete = (state, window, serial, ust, msc, kind, mode) => { const major = present_major(state)
  for (const entry of contexts(state, window, PRESENT_EVENT_MASK.CompleteNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(events_of(entry.client).complete(major, sequence, entry.eid, window, serial, kind, mode, ust, msc))
  }}
const window_alive = (state, id) => state.resources.get(id)?.type === 'window'
const record_alive = (state, record) =>
  window_alive(state, record.window) && state.resources.get(record.pixmap)?.type === 'pixmap'
export const notify_msc = (state, window, record) => { if (!(record.targetMsc > 0)) { const ust = now_us()
    notify_complete(state, window, record.serial, ust, current_msc(state, ust), PRESENT_COMPLETE_KIND.NotifyMSC, PRESENT_COMPLETE_MODE.Copy)
    return null}
  const target = resolve_target(state, record, 0)
  return enqueue(state, target.ust + present_lead(period_of(state)), () => {
    notify_complete(state, window, record.serial, target.ust, target.msc, PRESENT_COMPLETE_KIND.NotifyMSC, PRESENT_COMPLETE_MODE.Copy)
    return null})}
export const notify_configure = (state, window) => { const major = present_major(state)
  const record = { window: window.id, x: window.x, y: window.y, width: window.width, height: window.height,
    offX: 0, offY: 0, pixmapWidth: window.width, pixmapHeight: window.height, pixmapFlags: 0,}
  for (const entry of contexts(state, window.id, PRESENT_EVENT_MASK.ConfigureNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(events_of(entry.client).configure(major, sequence, entry.eid, record))}
  return null}
const trigger_fence = async (state, id) => { if (id === 0) return null
  const fence = state.resources.get(id)
  if (fence !== undefined && fence.type === 'fence') await fence_trigger(fence)
  return null}
const upload = async (renderer, pixmap, image) => {
  if (renderer.software !== true || typeof pixmap.read !== 'function') return null
  const frame = await with_pin(pixmap, () => pixmap.read()).catch(the_error)
  if (frame === null || frame instanceof Error) return null
  const area = { x: 0, y: 0, width: pixmap.width, height: pixmap.height, stride: frame.stride, bytes: frame.bytes }
  await Promise.resolve(renderer.upload(image, area)).catch(the_error)
  return null}
const copy_failed = (reason) => report(Object.assign(new Error(reason), { name: 'PresentCopyError' }))
const blank_import = (renderer, pixmap, image) =>
  renderer.software !== true && pixmap.fd >= 0 && image.imported !== true
const cached_image = (pixmap) => { const image = pixmap?.image ?? null
  if (image === null) return null
  return pixmap.imageWidth === pixmap.width && pixmap.imageHeight === pixmap.height ? image : null}
const presented_image = (state, pixmap) => pixmap == null
    ? Promise.resolve(null)
    : with_pin(pixmap, () => image_for_pixmap(state, pixmap)).catch(the_null)
const copy_pixmap = async (state, record, prepared = null) => {
  const window = state.resources.get(record.window), pixmap = state.resources.get(record.pixmap)
  if (window === undefined || pixmap === undefined) return MISSING
  const renderer = renderer_of(state)
  if (renderer === null) return copy_failed('no window, pixmap or renderer')
  const source = prepared ?? cached_image(pixmap) ?? await with_pin(pixmap, () => image_for_pixmap(state, pixmap))
  if (source === null) return copy_failed('the pixmap has no image')
  if (blank_import(renderer, pixmap, source)) return copy_failed('the dma-buf import fell back to a blank image')
  await upload(renderer, pixmap, source)
  const box = { x: 0, y: 0, width: pixmap.width, height: pixmap.height }
  paint_image(state, window, source, box, { ...box, x: record.xOffset, y: record.yOffset }, 'src')
  mark_damage(state, record.window, 0, 0, window.width, window.height)
  if (renderer.software === true) await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
  return null}
const paint_present = async (state, record) => {
  const window = state.resources.get(record.window), pixmap = state.resources.get(record.pixmap)
  if (window === undefined || pixmap === undefined) return MISSING
  const direct = state.backend?.presentDirect, copy_only = (record.options & PRESENT_OPTION.Copy) !== 0
  if (!copy_only && typeof direct === 'function') {
    const handled = await Promise.resolve(direct(state, window, pixmap, record)).catch(the_error)
    if (handled === true) { record.direct = true
      return PRESENT_COMPLETE_MODE.Flip}}
  const image = cached_image(pixmap) ?? await presented_image(state, pixmap)
  if (!record_alive(state, record)) return MISSING
  if (!copy_only && can_sample(state, window, pixmap, image, record)) {
    const previous = attach(window, pixmap, image, record)
    record.sampled = true
    mark_damage(state, record.window, 0, 0, window.width, window.height)
    if (previous !== null) retire_source(state, previous)
    return PRESENT_COMPLETE_MODE.Flip}
  const copied = await copy_pixmap(state, record, image)
  return copied === MISSING ? MISSING : PRESENT_COMPLETE_MODE.Copy}
const released = (state, pixmap) => { const backend = state.backend, direct = backend?.direct
  if (direct != null && direct.pixmap === pixmap) return false
  return backend?.directPending !== true}
const drain_idles = async (state) => { const queue = pending_idles(state)
  if (queue.length === 0) return null
  const remaining = []
  for (const record of queue) { if (!released(state, record.pixmap)) { remaining.push(record)
      continue
    }
    await trigger_fence(state, record.idleFence)
    notify_idle(state, record)}
  state.presentIdles = remaining
  return null}
const notify_idle = (state, record) => { const major = present_major(state)
  for (const entry of contexts(state, record.window, PRESENT_EVENT_MASK.IdleNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(events_of(entry.client).idle(major, sequence, entry.eid, record.window, record.serial, record.pixmap, record.idleFence))
  }}
const complete_present = async (state, record, mode, target) => {
  const msc = target === null ? current_msc(state, now_us()) : target.msc, ust = target === null ? now_us() : target.ust
  notify_complete(state, record.window, record.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, mode)
  for (const notify of record.notifies) {
    notify_complete(state, notify.window, notify.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, mode)}
  await drain_idles(state)
  if (record.sampled === true) return null
  if (!released(state, record.pixmap)) { pending_idles(state).push(record)
    install_pump(state)
    return null}
  await trigger_fence(state, record.idleFence)
  notify_idle(state, record)
  return null}
const drain_flips = async (state) => { const queue = pending_flips(state)
  if (queue.length === 0 || state.backend?.directPending === true || state.backend?.flipPending === true) return null
  const remaining = []
  for (const entry of queue) {
    if (state.backend?.directPending === true || state.backend?.flipPending === true || entry.record.directDone === true) {
      remaining.push(entry)
      continue
    }
    const msc = (state.frame ?? 0) > 0 ? state.frame : current_msc(state, now_us())
    await complete_present(state, entry.record, entry.mode, { msc, ust: vblank_ust(state, msc) })}
  state.presentFlips = remaining
  return null}
const direct_waiting = (state, record) => { const backend = state.backend
  if (backend?.directPending === true) return true
  if (backend?.flipPending !== true) return false
  return !(backend.direct?.pixmap === record.pixmap && backend.direct?.window === record.window)}
const deliver = async (state, record, ready, target) => { const painted = await ready
  if (painted === MISSING) return settle_missing(state, record)
  const mode = painted === PRESENT_COMPLETE_MODE.Flip ? PRESENT_COMPLETE_MODE.Flip : PRESENT_COMPLETE_MODE.Copy
  if (record.direct === true && mode === PRESENT_COMPLETE_MODE.Flip) { if (direct_waiting(state, record)) {
      pending_flips(state).push({ record, mode, target })
      install_pump(state)
      return null}
    return complete_present(state, record, mode, target)}
  if (flip_driven(state) !== true) return complete_present(state, record, mode, target)
  awaiting(state).push({ record, mode, since: Date.now() })
  install_flip_hooks(state)
  return null}
const fence_ready = (state, id) => { if (!(id > 0)) return Promise.resolve(true)
  const fence = state.resources.get(id)
  return fence === undefined ? Promise.resolve(true) : fence_done(fence)}
const present_ready = async (state, record) => { if (!record_alive(state, record)) return true
  if (!(await fence_ready(state, record.waitFence))) return false
  return pixmap_ready(state, state.resources.get(record.pixmap))}
const deliver_when_ready = async (state, record, target) => { if (await present_ready(state, record)) {
    return deliver(state, record, paint_present(state, record).catch(report), target)}
  fence_waits(state).push({ record, target, until: Date.now() + FENCE_WAIT_MS })
  install_pump(state)
  return null}
const drain_fences = async (state) => { const queue = fence_waits(state)
  if (queue.length === 0) return null
  const now = Date.now(), waiting = []
  for (const entry of queue) { const ready = await present_ready(state, entry.record)
    if (!ready && now < entry.until) { waiting.push(entry)
      continue
    }
    if (!ready) await wait_dmabuf_read(state, state.resources.get(entry.record.pixmap), 1000)
    await deliver(state, entry.record, paint_present(state, entry.record).catch(report), entry.target)}
  state.presentFences = waiting
  return null}
const settle_missing = async (state, record) => { if (window_alive(state, record.window)) {
    const ust = now_us(), msc = current_msc(state, ust)
    notify_complete(state, record.window, record.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, PRESENT_COMPLETE_MODE.Copy)
    for (const notify of record.notifies) {
      notify_complete(state, notify.window, notify.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, PRESENT_COMPLETE_MODE.Copy)
    }}
  await trigger_fence(state, record.idleFence)
  return null}
const pump = async (state) => { sweep_present_tables(state)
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
  return null}
const until_deadline = (entry, now) => (Number.isFinite(entry.until) ? Math.max(0, entry.until - now) : Infinity)
const since_deadline = (entry, now, span) => (Number.isFinite(entry.since) ? Math.max(0, entry.since + span - now) : Infinity)
export const present_wakeup = (state, now) => { let next = Infinity
  if ((state.presentFences?.length ?? 0) > 0) next = Math.min(next, FENCE_POLL_MS)
  for (const list of [state.presentHeld, state.presentRetired]) {
    for (const entry of list ?? []) next = Math.min(next, until_deadline(entry, now))}
  for (const entry of state.presentAwaiting ?? []) next = Math.min(next, since_deadline(entry, now, EXPIRY_MS))
  for (const entries of state.presentComposed?.values?.() ?? []) {
    for (const entry of entries) next = Math.min(next, since_deadline(entry, now, COMPOSED_EXPIRY_MS))}
  return next}
export const present = (state, record) => { if ((record.options & PRESENT_OPTION.Async) !== 0) {
    Promise.resolve().then(() => deliver_when_ready(state, record, null)).catch(report)
    return null}
  const target = schedule(state, record)
  return enqueue(state, target.ust, () => deliver_when_ready(state, record, target))}
export const queue_present = (state, record) =>
  record.pixmap > 0 ? enqueue(state, now_us(), () => copy_pixmap(state, record)) : null
