import { attempt } from '../async.js'
import { fail } from './result.js'
import { frame as frame_message } from './protocol.js'
import { EVENT_MASK, select_input } from 'rt:x11/wire.js'
import {
  capture_rects,
  create_damage,
  guard_direct_scanout,
  verify_direct_scanout_guard,
  verify_readback,
} from './capture.js'
import { allocate_id, cleanup_record, create_record } from './source-x-support.js'
const find_subscription = (state, reader, connection, meta, window) => {
  const existing = state.records.get(window)
  if (existing !== undefined) return { record: existing, created: false }
  const record = create_record(reader, connection, meta, window)
  state.records.set(window, record)
  return { record, created: true }
}
const discard_record = async (state, record, created) => {
  if (!created) return
  await cleanup_record(state, record)
  state.records.delete(record.window)
}
const ensure_damage = async (state, record, xid) => {
  if (state.damage_major === 0 || record.damage_id !== 0) return null
  const id = allocate_id(state)
  const damage = await create_damage(state.connection, state.damage_major, { damage: id, drawable: xid, level: 0 })
  if (damage instanceof Error) return damage
  record.damage_id = id
  return null
}
const ensure_selected = async (connection, xid) =>
  await attempt(() => connection.send(select_input(xid, EVENT_MASK.STRUCTURE_NOTIFY | EVENT_MASK.PROPERTY_CHANGE)))
const ensure_guard = async (state, options, record, xid) => {
  if (options.guard_direct_scanout === false || record.guarded === true) return null
  const guarded = await guard_direct_scanout(state.connection, state.atoms ?? {}, xid)
  if (guarded instanceof Error) return guarded
  record.guarded = guarded?.guarded === true
  if (options.verify_guard !== true || !record.guarded) return null
  const verified = await verify_direct_scanout_guard(state.connection, state.atoms ?? {}, xid)
  return verified instanceof Error || verified?.ok === false ? verified : null
}
const initial_readback = async (connection, record, xid, options) => {
  if (options.verify_readback !== true) return null
  const rect = { x: 0, y: 0, w: record.width, h: record.height }
  return verify_readback(connection, xid, rect, {
    width: record.width,
    height: record.height,
    depth: record.depth,
    byte_order: connection.image_byte_order ?? 0,
    compare: options.compare_readback === true,
  })
}
const capture_options = (connection, record) => ({
  width: record.width,
  height: record.height,
  depth: record.depth,
  byte_order: connection.image_byte_order ?? 0,
})
const subscribe_guard_step = async (state, options, record, xid, created) => {
  const guard_error = await ensure_guard(state, options, record, xid)
  if (guard_error === null) return null
  await discard_record(state, record, created)
  const errors = guard_error.errors ?? [guard_error.message ?? 'direct-scanout guard verification failed']
  return fail(errors)
}
const subscribe_initial_frame = async (state, options, record, xid, created) => {
  const readback = await initial_readback(state.connection, record, xid, options)
  if (readback instanceof Error) {
    await discard_record(state, record, created)
    return { error: fail([readback.message]) }
  }
  const rects = [{ x: 0, y: 0, w: record.width, h: record.height }]
  const captured = await capture_rects(state.connection, xid, rects, capture_options(state.connection, record))
  if (captured instanceof Error) {
    await discard_record(state, record, created)
    return { error: fail([captured.message]) }
  }
  return { captured, readback }
}
const attach_subscriber = (record, request) => {
  const peer = request.peer ?? ''
  record.subscribers.set(peer, typeof request.send_frame === 'function' ? request.send_frame : null)
  record.serial += 1
}
const subscribe_window = async (state, options, reader, connection, request = {}) => {
  await state.init()
  const meta = await reader.meta(request.window)
  if (meta === null) return fail([`window not found: ${request.window}`])
  const xid = reader.xid_of(request.window)
  if (xid === null) return fail([`window not found: ${request.window}`])
  const { record, created } = find_subscription(state, reader, connection, meta, request.window)
  record.meta = meta
  record.width = meta.geometry.width
  record.height = meta.geometry.height
  const damage_error = await ensure_damage(state, record, xid)
  if (damage_error !== null) {
    await discard_record(state, record, created)
    return fail([damage_error.message])
  }
  const selected = await ensure_selected(connection, xid)
  if (selected instanceof Error) {
    await discard_record(state, record, created)
    return fail([selected.message])
  }
  const guard_error = await subscribe_guard_step(state, options, record, xid, created)
  if (guard_error !== null) return guard_error
  const initial = await subscribe_initial_frame(state, options, record, xid, created)
  if (initial.error !== undefined) return initial.error
  attach_subscriber(record, request)
  const frame = frame_message({
    window: request.window,
    serial: record.serial,
    width: record.width,
    height: record.height,
    format: 'bgra8888',
    full: true,
    rects: initial.captured.rects,
    payload: initial.captured.payload,
  })
  return {
    ok: true,
    window: request.window,
    meta,
    frame,
    subscribed: true,
    direct_scanout_guard: record.guarded,
    ...(initial.readback === null
      ? {}
      : { readback_verified: initial.readback.ok, readback_bytes: initial.readback.bytes }),
  }
}
const unsubscribe_window = async (state, request = {}) => {
  const record = state.records.get(request.window)
  if (record === undefined) return { ok: true, window: request.window, unsubscribed: true }
  if (request.peer === undefined || request.peer === null) record.subscribers.clear()
  else record.subscribers.delete(request.peer)
  if (record.subscribers.size === 0) {
    await cleanup_record(state, record)
    state.records.delete(request.window)
  }
  return { ok: true, window: request.window, unsubscribed: true }
}
export { subscribe_window, unsubscribe_window }
