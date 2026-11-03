// present — the copy into the window, its notification events and fences.

import { writer } from 'rt:x11/server/protocol/writer.js'
import { EVENT, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import {
  PRESENT_EVENT,
  PRESENT_EVENT_MASK,
  PRESENT_COMPLETE_KIND,
  PRESENT_COMPLETE_MODE,
  PRESENT_OPTION,
} from 'rt:x11/server/protocol/present.js'
import { image as paint_image, renderer_of } from './render_ops.js'
import { image_for_pixmap } from './drawables.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { align_msc, current_msc, period_of, vblank_ust } from '../backend/vblank.js'
import { with_pin } from '../backend/pixmap.js'
import { fence_done, wait_dmabuf_read } from './present-fence.js'

const TWO32 = 0x100000000
const the_null = () => null
const the_error = (error) => error

const now_us = () => Date.now() * 1000

const report = (error) => {
  console.error('dominux: present failed:', error?.stack ?? error)
  return error
}

export { current_msc, vblank_ust }

const present_marks = (state) => state.presentMarks ?? (state.presentMarks = new Map())
const pending_idles = (state) => state.presentIdles ?? (state.presentIdles = [])
const pending_flips = (state) => state.presentFlips ?? (state.presentFlips = [])

const resolve_target = (state, record, mark) => {
  const now = current_msc(state, now_us())
  const wanted = record.targetMsc > 0 ? record.targetMsc : now + 1
  const msc = align_msc(Math.max(wanted, now + 1, mark + 1), record.divisor ?? 0, record.remainder ?? 0)
  return { msc, ust: vblank_ust(state, msc) }
}

// Back-to-back presents without a target still need consecutive vblanks; the
// per-window mark is what turns target_msc=0 into 120 Hz pacing instead of a
// pile of completions on the same frame.
const schedule = (state, record) => {
  const marks = present_marks(state)
  const target = resolve_target(state, record, marks.get(record.window) ?? 0)
  marks.set(record.window, target.msc)
  return target
}

// The server loop only yields to timers every YIELD_MS, so deadlines are
// drained from the per-iteration hook instead of sleeping on setTimeout.
const enqueue = (state, ust, task, meta = null) => {
  const queue = state.presents ?? (state.presents = [])
  queue.push({ ust, task, ...meta })
  install_pump(state)
  return null
}

const install_pump = (state) => {
  if (state.presentPump === true) return null
  state.presentPump = true
  const flush = state.flushReadbacks
  state.flushReadbacks = async (target) => {
    await pump(target)
    return flush === undefined ? null : flush(target)
  }
  return null
}

// A present is completed, not displayed, by this path: the compositor flips the
// copied frame on a later vblank. Completing at the target vblank would leave a
// vsync-paced client no time to render and present again before the next one, so
// it could only ever reach every second vblank — half the panel rate. Running
// the present half a period early hands the client the whole following period.
export const present_lead = (period) => period >> 1

// A tick that missed its wake-up collects several due presents for one window.
// Only the newest can reach the screen, so copying the older buffers first is
// work that makes the next tick later still: a burst of copies, then a stall.
// The superseded requests are completed as Skip instead — the client still gets
// one event per request, but its buffer is never sampled.
const newest_per_window = (due) => {
  const latest = new Map()
  for (let index = 0; index < due.length; index++) {
    if (due[index].window !== undefined) latest.set(due[index].window, index)
  }
  return latest
}

const pump = async (state) => {
  await drain_fences(state)
  await drain_flips(state)
  await drain_idles(state)
  const queue = state.presents ?? []
  const lead = present_lead(period_of(state))
  const now = now_us()
  const due = queue.filter((entry) => entry.ust - now <= lead)
  if (due.length === 0) return null
  state.presents = queue.filter((entry) => entry.ust - now > lead)
  const latest = newest_per_window(due)
  for (let index = 0; index < due.length; index++) {
    const entry = due[index]
    const superseded = entry.window !== undefined && latest.get(entry.window) !== index
    await Promise.resolve().then(superseded ? entry.superseded : entry.task).catch(report)
  }
  return null
}

const selections = (state) => state.presentSelections ?? (state.presentSelections = new Map())

// A selection is keyed by the client's event id, but the id belongs to the
// client: once that connection is gone the id is free for the next client.
const live_selection = (table, eid) => {
  const existing = table.get(eid)
  if (existing === undefined) return undefined
  if (existing.client.closed !== true) return existing
  table.delete(eid)
  return undefined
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
  return null
}

const contexts = (state, window, mask) =>
  [...selections(state).values()]
    .filter((entry) => entry.window === window && (entry.mask & mask) !== 0 && entry.client.closed !== true)

const present_major = (state) => state.byName?.get('PRESENT')?.major ?? 0

const event = (major, sequence, evtype, little, body) => {
  const w = writer({ little, size: 64 })
  w.u8(EVENT.GenericEvent).u8(major).u16(sequence)
  const length_at = w.length
  w.u32(0)
  w.u16(evtype)
  body(w)
  w.align()
  w.patch_u32(length_at, w.length / 4 - 8)
  return w.finish()
}

const split = (value) => [value >>> 0, Math.floor(value / TWO32)]

export const complete_event = (major, sequence, little, record) => {
  const ust = split(record.ust)
  const msc = split(record.msc)
  return event(major, sequence, PRESENT_EVENT.CompleteNotify, little, (w) => {
    w.u8(record.kind).u8(record.mode).u32(record.eid).u32(record.window).u32(record.serial)
    w.u32(ust[0]).u32(ust[1]).u32(msc[0]).u32(msc[1])
  })
}

export const idle_event = (major, sequence, little, record) =>
  event(major, sequence, PRESENT_EVENT.IdleNotify, little, (w) => {
    w.pad(2).u32(record.eid).u32(record.window).u32(record.serial)
    w.u32(record.pixmap).u32(record.idleFence)
  })

export const configure_event = (major, sequence, little, record) =>
  event(major, sequence, PRESENT_EVENT.ConfigureNotify, little, (w) => {
    w.pad(2).u32(record.eid).u32(record.window)
    w.i16(record.x).i16(record.y).u16(record.width).u16(record.height)
    w.i16(record.offX).i16(record.offY)
    w.u16(record.pixmapWidth).u16(record.pixmapHeight).u32(record.pixmapFlags)
  })

const notify_complete = (state, window, serial, ust, msc, kind, mode) => {
  const major = present_major(state)
  for (const entry of contexts(state, window, PRESENT_EVENT_MASK.CompleteNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(complete_event(major, sequence, entry.client.little, {
      eid: entry.eid,
      window,
      serial,
      kind,
      mode,
      ust,
      msc,
    }))
  }
}

export const notify_msc = (state, window, record) => {
  if (!(record.targetMsc > 0)) {
    const ust = now_us()
    const msc = current_msc(state, ust)
    notify_complete(state, window, record.serial, ust, msc, PRESENT_COMPLETE_KIND.NotifyMSC, PRESENT_COMPLETE_MODE.Copy)
    return null
  }
  const target = resolve_target(state, record, 0)
  return enqueue(state, target.ust, () => {
    notify_complete(state, window, record.serial, target.ust, target.msc,
      PRESENT_COMPLETE_KIND.NotifyMSC, PRESENT_COMPLETE_MODE.Copy)
    return null
  })
}

export const notify_configure = (state, window) => {
  const major = present_major(state)
  const record = {
    window: window.id,
    x: window.x,
    y: window.y,
    width: window.width,
    height: window.height,
    offX: 0,
    offY: 0,
    pixmapWidth: window.width,
    pixmapHeight: window.height,
    pixmapFlags: 0,
  }
  for (const entry of contexts(state, window.id, PRESENT_EVENT_MASK.ConfigureNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(configure_event(major, sequence, entry.client.little, { ...record, eid: entry.eid }))
  }
  return null
}

const trigger_fence = async (state, id) => {
  if (id === 0) return null
  const fence = state.resources.get(id)
  if (fence === undefined || fence.type !== 'fence') return null
  fence.triggered = true
  const pointer = await fence.ready?.catch(the_null)
  if (pointer === null || pointer === undefined) return null
  await fence.shim.write_bytes(pointer, Uint8Array.of(1, 0, 0, 0)).catch(the_error)
  return null
}

const upload = async (renderer, pixmap, image) => {
  if (renderer.software !== true || typeof pixmap.read !== 'function') return null
  const frame = await with_pin(pixmap, () => pixmap.read()).catch(the_error)
  if (frame === null || frame instanceof Error) return null
  const area = { x: 0, y: 0, width: pixmap.width, height: pixmap.height, stride: frame.stride, bytes: frame.bytes }
  await Promise.resolve(renderer.upload(image, area)).catch(the_error)
  return null
}

const copy_failed = (reason) => report(Object.assign(new Error(reason), { name: 'PresentCopyError' }))

const blank_import = (renderer, pixmap, image) =>
  renderer.software !== true && pixmap.fd >= 0 && image.imported !== true

const copy_pixmap = async (state, record) => {
  const window = state.resources.get(record.window)
  const pixmap = state.resources.get(record.pixmap)
  const renderer = renderer_of(state)
  if (window === undefined || pixmap === undefined || renderer === null) {
    return copy_failed('no window, pixmap or renderer')
  }
  await wait_dmabuf_read(state, pixmap, present_lead(period_of(state)))
  const source = await with_pin(pixmap, () => image_for_pixmap(state, pixmap))
  if (source === null) return copy_failed('the pixmap has no image')
  if (blank_import(renderer, pixmap, source)) return copy_failed('the dma-buf import fell back to a blank image')
  await upload(renderer, pixmap, source)
  const box = { x: 0, y: 0, width: pixmap.width, height: pixmap.height }
  paint_image(state, window, source, box, { ...box, x: record.xOffset, y: record.yOffset }, 'src')
  mark_damage(state, record.window, 0, 0, window.width, window.height)
  const flushed = await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
  return flushed instanceof Error ? copy_failed(flushed.message) : null
}

// A direct scanout owns the CRTC itself; copying into the window would negate
// the whole point, so only the composed path reaches copy_pixmap for it.
const paint_present = async (state, record) => {
  const window = state.resources.get(record.window)
  const pixmap = state.resources.get(record.pixmap)
  const direct = state.backend?.presentDirect
  const copy_only = (record.options & PRESENT_OPTION.Copy) !== 0
  if (!copy_only && typeof direct === 'function' && window !== undefined && pixmap !== undefined) {
    const handled = await Promise.resolve(direct(state, window, pixmap)).catch(the_error)
    if (handled === true) return PRESENT_COMPLETE_MODE.Flip
  }
  await copy_pixmap(state, record)
  return PRESENT_COMPLETE_MODE.Copy
}

// A flipped pixmap stays on screen until another flip replaces it. Reporting
// idle earlier would invite the client to write into memory the CRTC is still
// scanning, so the record waits for backend.direct to move off it.
const released = (state, pixmap) => {
  const backend = state.backend
  const direct = backend?.direct
  if (direct === null || direct === undefined) return true
  if (direct.pixmap === pixmap) return false
  return backend.directPending !== true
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

const notify_idle = (state, record) => {
  const major = present_major(state)
  for (const entry of contexts(state, record.window, PRESENT_EVENT_MASK.IdleNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(idle_event(major, sequence, entry.client.little, {
      eid: entry.eid,
      window: record.window,
      serial: record.serial,
      pixmap: record.pixmap,
      idleFence: record.idleFence,
    }))
  }
}

const complete_present = async (state, record, mode, target) => {
  const msc = target === null ? current_msc(state, now_us()) : target.msc
  const ust = target === null ? now_us() : target.ust
  notify_complete(state, record.window, record.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, mode)
  for (const notify of record.notifies) {
    notify_complete(state, notify.window, notify.serial, ust, msc, PRESENT_COMPLETE_KIND.Pixmap, mode)
  }
  await drain_idles(state)
  if (!released(state, record.pixmap)) {
    pending_idles(state).push(record)
    install_pump(state)
    return null
  }
  await trigger_fence(state, record.idleFence)
  notify_idle(state, record)
  return null
}

// A flip is real only when the kernel reports it; only then has the clock
// anchored to that frame. Reporting from a pre-flip synthetic clock would make
// the same client see MSC jump to the kernel frame domain on the first flip.
const drain_flips = async (state) => {
  const queue = pending_flips(state)
  if (queue.length === 0) return null
  if (state.backend?.directPending === true) return null
  const remaining = []
  for (const entry of queue) {
    if (state.backend?.directPending === true) {
      remaining.push(entry)
      continue
    }
    const msc = (state.frame ?? 0) > 0 ? state.frame : current_msc(state, now_us())
    await complete_present(state, entry.record, entry.mode, { msc, ust: vblank_ust(state, msc) })
  }
  state.presentFlips = remaining
  return null
}

const deliver = async (state, record, ready, target) => {
  const painted = await ready
  const mode = painted === PRESENT_COMPLETE_MODE.Flip ? PRESENT_COMPLETE_MODE.Flip : PRESENT_COMPLETE_MODE.Copy
  if (mode === PRESENT_COMPLETE_MODE.Flip && state.backend?.directPending === true) {
    pending_flips(state).push({ record, mode, target })
    install_pump(state)
    return null
  }
  return complete_present(state, record, mode, target)
}

const FENCE_WAIT_MS = 250
const fence_waits = (state) => state.presentFences ?? (state.presentFences = [])

const fence_ready = (state, id) => {
  if (!(id > 0)) return Promise.resolve(true)
  const fence = state.resources.get(id)
  return fence === undefined ? Promise.resolve(true) : fence_done(fence)
}

// A client that renders on the GPU presents a pixmap before its own fence
// signals. Copying it earlier reads a half-drawn buffer, which is exactly the
// flicker a GPU-rendered window shows, so the present waits for the fence and a
// missed signal falls through rather than wedging the queue.
const deliver_when_ready = async (state, record, target) => {
  if (await fence_ready(state, record.waitFence)) {
    return deliver(state, record, paint_present(state, record).catch(report), target)
  }
  fence_waits(state).push({ record, target, until: Date.now() + FENCE_WAIT_MS })
  install_pump(state)
  return null
}

const drain_fences = async (state) => {
  const queue = fence_waits(state)
  if (queue.length === 0) return null
  const now = Date.now()
  const waiting = []
  for (const entry of queue) {
    if (!(await fence_ready(state, entry.record.waitFence)) && now < entry.until) {
      waiting.push(entry)
      continue
    }
    await deliver(state, entry.record, paint_present(state, entry.record).catch(report), entry.target)
  }
  state.presentFences = waiting
  return null
}

export const present = (state, record) => {
  if ((record.options & PRESENT_OPTION.Async) !== 0) {
    Promise.resolve().then(() => deliver_when_ready(state, record, null)).catch(report)
    return null
  }
  const target = schedule(state, record)
  const superseded = () => complete_present(state, record, PRESENT_COMPLETE_MODE.Skip, target)
  const meta = { window: record.window, superseded }
  return enqueue(state, target.ust, () => deliver_when_ready(state, record, target), meta)
}

export const queue_present = (state, record) =>
  record.pixmap > 0 ? enqueue(state, now_us(), () => copy_pixmap(state, record)) : null
