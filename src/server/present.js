// present — the copy into the window, its notification events and fences.

import { writer } from '../protocol/writer.js'
import { EVENT, ERROR } from '../protocol/opcodes.js'
import {
  PRESENT_EVENT,
  PRESENT_EVENT_MASK,
  PRESENT_COMPLETE_KIND,
  PRESENT_COMPLETE_MODE,
} from '../protocol/present.js'
import { image as paint_image, renderer_of } from './render_ops.js'
import { image_for_pixmap } from './drawables.js'
import { mark_damage } from './damage.js'
import { absolute_position } from './windows.js'

const TWO32 = 0x100000000
const the_null = () => null
const the_error = (error) => error

const selections = (state) => state.presentSelections ?? (state.presentSelections = new Map())

export const select_input = (state, client, eid, window, mask) => {
  const table = selections(state)
  const existing = table.get(eid)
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

const notify_complete = (state, window, serial, ust, msc, kind) => {
  const major = present_major(state)
  for (const entry of contexts(state, window, PRESENT_EVENT_MASK.CompleteNotify)) {
    const sequence = entry.client.sequence & 0xffff
    entry.client.out.push(complete_event(major, sequence, entry.client.little, {
      eid: entry.eid,
      window,
      serial,
      kind,
      mode: PRESENT_COMPLETE_MODE.Copy,
      ust,
      msc,
    }))
  }
}

export const notify_msc = (state, window, serial) => {
  notify_complete(state, window, serial, Date.now() * 1000, state.frame ?? 0, PRESENT_COMPLETE_KIND.NotifyMSC)
  return null
}

export const notify_configure = (state, window) => {
  const major = present_major(state)
  const origin = absolute_position(state, window)
  const record = {
    window: window.id,
    x: origin.x,
    y: origin.y,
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
  const frame = await pixmap.read().catch(the_error)
  if (frame === null || frame instanceof Error) return null
  const area = { x: 0, y: 0, width: pixmap.width, height: pixmap.height, stride: frame.stride, bytes: frame.bytes }
  await Promise.resolve(renderer.upload(image, area)).catch(the_error)
  return null
}

const copy_pixmap = async (state, record) => {
  const window = state.resources.get(record.window)
  const pixmap = state.resources.get(record.pixmap)
  const renderer = renderer_of(state)
  if (window === undefined || pixmap === undefined || renderer === null) return null
  const source = await image_for_pixmap(state, pixmap)
  if (source === null) return null
  await upload(renderer, pixmap, source)
  const box = { x: 0, y: 0, width: pixmap.width, height: pixmap.height }
  paint_image(state, window, source, box, { ...box, x: record.xOffset, y: record.yOffset }, 'src')
  mark_damage(state, record.window, 0, 0, window.width, window.height)
  await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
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

const deliver = async (state, record) => {
  await copy_pixmap(state, record)
  state.frame = (state.frame ?? 0) + 1
  const ust = Date.now() * 1000
  notify_complete(state, record.window, record.serial, ust, state.frame, PRESENT_COMPLETE_KIND.Pixmap)
  for (const notify of record.notifies) {
    notify_complete(state, notify.window, notify.serial, ust, state.frame, PRESENT_COMPLETE_KIND.Pixmap)
  }
  await trigger_fence(state, record.idleFence)
  notify_idle(state, record)
  return null
}

const report = (error) => {
  console.error('dominux: present failed:', error?.stack ?? error)
  return error
}

export const present = (state, record) => {
  Promise.resolve().then(() => deliver(state, record)).catch(report)
  return null
}

export const queue_present = (state, record) => {
  const queue = state.presents ?? (state.presents = [])
  queue.push(record)
  return record
}
