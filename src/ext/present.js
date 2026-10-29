// PRESENT 1.4 — pixmap presentation, MSC notifications and completion events.

import { PRESENT, PRESENT_EVENT, PRESENT_CAPABILITY, PRESENT_COMPLETE_KIND } from '../protocol/present.js'
import { generic_event } from '../protocol/events.js'
import { deliver_to_client } from '../server/events.js'
import { queue_present, take_present, complete_present } from '../server/present.js'

const SERVER_MAJOR = 1
const SERVER_MINOR = 4

export const extension = {
  name: 'PRESENT',
  handle(ctx) {
    const r = ctx.req.r
    switch (ctx.req.data) {
      case PRESENT.QueryVersion: return query_version(ctx, r)
      case PRESENT.Pixmap: return present_pixmap(ctx, r)
      case PRESENT.NotifyMSC: return notify_msc(ctx, r)
      case PRESENT.SelectInput: return select_input(ctx, r)
      case PRESENT.QueryCapabilities: return query_capabilities(ctx)
      case PRESENT.PixmapSynced: return present_pixmap(ctx, r)
      default: return ctx.bad()
    }
  },
}

const query_version = (ctx, r) => {
  const client_major = r.u32()
  const client_minor = r.u32()
  const minor = client_major === SERVER_MAJOR ? Math.min(client_minor, SERVER_MINOR) : SERVER_MINOR
  return ctx.reply(0, (w) => { w.u32(SERVER_MAJOR); w.u32(minor) })
}

const query_capabilities = (ctx) =>
  ctx.reply(0, (w) => w.u32(PRESENT_CAPABILITY.Async | PRESENT_CAPABILITY.Fence | PRESENT_CAPABILITY.UST))

const read_u64 = (r) => ({ low: r.u32(), high: r.u32() })

const split_u64 = (value) => [value >>> 0, Math.floor(value / 0x100000000)]

const complete_event = (ctx, record, kind) => {
  const entry = ctx.extension
  const ust = split_u64(ctx.state.time * 1000)
  const msc = split_u64(ctx.state.frame ?? 0)
  return generic_event(ctx.client.sequence & 0xffff, {
    extension: entry.major,
    eventType: entry.firstEvent + PRESENT_EVENT.CompleteNotify,
    body: (w) => {
      w.u32(record.eid).u32(record.window).u32(record.serial)
      w.u32(ust[0]).u32(ust[1])
      w.u32(msc[0]).u32(msc[1])
      w.u8(kind).u8(0).pad(2)
    },
  }, ctx.client.little)
}

const idle_event = (ctx, pixmap) => {
  const entry = ctx.extension
  return generic_event(ctx.client.sequence & 0xffff, {
    extension: entry.major,
    eventType: entry.firstEvent + PRESENT_EVENT.IdleNotify,
    body: (w) => w.u32(0).u32(0).u32(0).u32(0).u32(pixmap),
  }, ctx.client.little)
}

const emit_complete = (ctx, record, kind) => deliver_to_client(ctx.client, complete_event(ctx, record, kind))

const present_pixmap = (ctx, r) => {
  const window = r.u32()
  const pixmap = r.u32()
  const serial = r.u32()
  r.u32()
  r.u32()
  const xOffset = r.i16()
  const yOffset = r.i16()
  const targetCrtc = r.u32()
  const waitFence = r.u32()
  const idleFence = r.u32()
  const options = r.u32()
  const targetMsc = read_u64(r)
  const divisor = read_u64(r)
  const remainder = read_u64(r)
  const count = r.u32()
  const notifies = []
  for (let i = 0; i < count; i++) notifies.push({ mode: r.u8(), kind: r.u8(), pad: r.u16(), eid: r.u32(), window: r.u32() })
  const record = { window, pixmap, serial, xOffset, yOffset, targetCrtc, waitFence, idleFence, options, targetMsc, divisor, remainder, notifies }
  queue_present(ctx.state, record)
  complete_present(ctx.state, take_present(ctx.state))
  for (const notify of notifies) {
    if (notify.kind === PRESENT_COMPLETE_KIND.Pixmap) emit_complete(ctx, { ...record, eid: notify.eid }, notify.kind)
  }
  if (idleFence !== 0) deliver_to_client(ctx.client, idle_event(ctx, pixmap))
  emit_msc(ctx)
  return null
}

const emit_msc = (ctx) => {
  const pending = ctx.state.presentMSC
  if (pending === undefined || pending === null) return
  emit_complete(ctx, { eid: pending.serial, window: pending.window, serial: pending.serial }, PRESENT_COMPLETE_KIND.NotifyMSC)
  ctx.state.presentMSC = null
}

const notify_msc = (ctx, r) => {
  const window = r.u32()
  const serial = r.u32()
  const targetMsc = read_u64(r)
  const divisor = read_u64(r)
  const remainder = read_u64(r)
  ctx.state.presentMSC = { window, serial, targetMsc, divisor, remainder }
  return null
}

const select_input = (ctx, r) => {
  const eid = r.u32()
  const window = r.u32()
  const mask = r.u32()
  const table = ctx.state.presentSelections ?? (ctx.state.presentSelections = new Map())
  table.set(`${ctx.client.id}:${window}`, { client: ctx.client.id, eid, window, mask })
  return null
}
