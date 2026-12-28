import { attempt } from '../async.js'
import { emit } from './handlers.js'
import { fail } from './result.js'
import { frame as frame_message } from './protocol.js'
import {
  damage_query_version,
  damage_query_version_reply,
  EVENT_MASK,
  parse_event,
  query_extension,
  query_extension_reply,
  select_input,
} from 'rt:x11/wire.js'
import { capture_rects, coalesce_rects, damage_rect, destroy_damage, subtract_damage, tile_rects } from './capture.js'
export const create_record = (reader, connection, meta, window) => ({
  window,
  xid: reader.xid_of(window),
  meta,
  width: meta.geometry.width,
  height: meta.geometry.height,
  depth: connection.depth ?? 24,
  damage_id: 0,
  subscribers: new Map(),
  dirty: [],
  serial: 0,
  capture: null,
  guarded: false,
})
export const allocate_id = (state) => {
  const base = state.connection.id_base ?? 0x400000
  const id = (base | state.next_id) >>> 0
  state.next_id = (state.next_id + 1) & 0x0fffff
  if (state.next_id === 0) state.next_id = 1
  return id
}
const pump_now = async (state, options = {}) => {
  let events = []
  if (Array.isArray(options.events)) events = options.events
  else if (typeof state.connection.pump === 'function') {
    const raw = await attempt(() => state.connection.pump({ damage_first_event: state.damage_first_event }))
    if (raw instanceof Error) return fail(raw.message)
    events = Array.isArray(raw) ? raw : []
  }
  const scheduled = new Set()
  const normalized = events.map((event) => normalize_event(state, event, options))
  for (const event of normalized) await handle_event(state, event, scheduled, options)
  return collect_frames(state, scheduled, normalized)
}
const collect_frames = async (state, scheduled, received) => {
  const frames = []
  const errors = []
  for (const record of scheduled) {
    const results = await schedule_capture(state, record)
    for (const result of Array.isArray(results) ? results : [results]) {
      if (result.ok === false) errors.push(...(result.errors ?? ['capture failed']))
      else if (result.frame !== undefined) frames.push(result.frame)
    }
  }
  return { ok: errors.length === 0, received, frames, errors }
}
export const make_pump = (state) => async (options = {}) => {
  await state.init()
  const run = () => pump_now(state, options)
  const next = state.pump_chain.then(run, run)
  state.pump_chain = next.then(() => undefined, () => undefined)
  return next
}
const reset_init = (state) => (error) => {
  state.init_promise = null
  throw error
}
const query_damage = async (state) => {
  const reply = await attempt(() => state.connection.roundtrip(query_extension('DAMAGE')))
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return
  const info = query_extension_reply(reply)
  if (!info.present) return
  const version = await attempt(() => state.connection.roundtrip(damage_query_version(info.major, 1, 1)))
  if (!(version instanceof Uint8Array) || version[0] !== 1) return
  state.damage_version = damage_query_version_reply(version)
  state.damage_major = info.major
  state.damage_first_event = info.first_event
}
export const init_state = async (state) => {
  if (state.initialized) return state.atoms
  if (state.init_promise !== null) return state.init_promise
  state.init_promise = (async () => {
    await state.reader.init()
    await query_damage(state)
    const root = state.connection.root ?? state.connection.screen?.root ?? 0
    if (root !== 0) {
      await attempt(() =>
        state.connection.send(select_input(root, EVENT_MASK.SUBSTRUCTURE_NOTIFY | EVENT_MASK.PROPERTY_CHANGE))
      )
    }
    state.atoms = state.reader.atoms()
    state.initialized = true
    return state.atoms
  })().catch(reset_init(state))
  return state.init_promise
}
const find_record = (state, event) => {
  if (typeof event.damage === 'number' && event.damage !== 0) {
    for (const record of state.records.values()) if (record.damage_id === event.damage) return record
  }
  const drawable = event.drawable ?? event.window
  for (const record of state.records.values()) if (record.xid === drawable) return record
  return null
}
export const cleanup_record = async (state, record) => {
  if (record.damage_id !== 0 && state.damage_major !== 0) {
    await destroy_damage(state.connection, state.damage_major, record.damage_id)
  }
  record.damage_id = 0
  record.dirty.length = 0
}
const capture_options = (state, record) => ({
  width: record.width,
  height: record.height,
  depth: record.depth,
  byte_order: state.connection.image_byte_order ?? 0,
})
const send_frame = async (record, frame) => {
  const sent = []
  for (const [peer, callback] of record.subscribers) {
    if (typeof callback !== 'function') continue
    sent.push({ peer, result: await attempt(() => callback(frame)) })
  }
  return sent
}
const flush_record = async (state, record) => {
  if (record.dirty.length === 0 || record.subscribers.size === 0) return { ok: true, sent: [] }
  const dirty = coalesce_rects(record.dirty, record.width, record.height)
  record.dirty.length = 0
  const rects = state.tile_size > 0 ? tile_rects(dirty, state.tile_size, record.width, record.height) : dirty
  if (rects.length === 0) return { ok: true, sent: [] }
  const captured = await capture_rects(state.connection, record.xid, rects, capture_options(state, record))
  if (captured instanceof Error) {
    record.dirty.push(...rects)
    return { ok: false, errors: [captured.message] }
  }
  record.serial += 1
  const frame = frame_message({
    window: record.window,
    serial: record.serial,
    width: record.width,
    height: record.height,
    format: 'bgra8888',
    full: false,
    rects: captured.rects,
    payload: captured.payload,
  })
  const sent = await send_frame(record, frame)
  if (record.damage_id !== 0 && state.damage_major !== 0) {
    const subtracted = await subtract_damage(state.connection, state.damage_major, record.damage_id)
    if (subtracted instanceof Error) sent.push({ peer: null, result: subtracted })
  }
  return { ok: true, frame, rects: captured.rects, sent }
}
const capture_loop = async (state, record) => {
  const results = []
  while (record.dirty.length > 0 && record.subscribers.size > 0) {
    const result = await flush_record(state, record)
    results.push(result)
    if (result.ok === false) break
  }
  return results
}
const schedule_capture = (state, record) => {
  if (record.capture !== null) return record.capture
  record.capture = capture_loop(state, record).finally(() => {
    record.capture = null
  })
  return record.capture
}
const normalize_event = (state, event, options) => {
  if (event instanceof Uint8Array) {
    return parse_event(event, { damage_first_event: options.damage_first_event ?? state.damage_first_event })
  }
  return event
}
const refresh_window = async (state, window) => {
  const record = state.records.get(window)
  const known = record !== undefined || state.reader.cache().has(window)
  const meta = await state.reader.meta(window)
  if (meta === null) {
    state.reader.cache().delete(window)
    if (record !== undefined) {
      await cleanup_record(state, record)
      state.records.delete(window)
    }
    if (known) emit(state, 'window', { action: 'remove', window })
    return null
  }
  if (record !== undefined) {
    record.meta = meta
    record.width = meta.geometry.width
    record.height = meta.geometry.height
  }
  emit(state, 'window', { action: known ? 'update' : 'add', window: meta.window, meta })
  return meta
}
const refresh_listing = async (state) => {
  const before = new Map(state.reader.cache())
  const listed = await state.reader.list()
  if (listed instanceof Error) return
  const live = new Map(listed.map((meta) => [meta.window, meta]))
  for (const [key, meta] of live) {
    const prior = before.get(key)
    if (prior === undefined) emit(state, 'window', { action: 'add', window: key, meta })
    else if (JSON.stringify(prior) !== JSON.stringify(meta)) {
      emit(state, 'window', { action: 'update', window: key, meta })
    }
  }
  for (const key of before.keys()) if (!live.has(key)) emit(state, 'window', { action: 'remove', window: key })
}
const root_id = (state) => state.connection.root ?? state.connection.screen?.root ?? 0
const remove_window = async (state, event, root) => {
  if (root !== 0 && event.window === root) return
  const window = state.reader.window_of(event.window)
  state.reader.cache().delete(window)
  const record = state.records.get(window)
  if (record !== undefined) {
    await cleanup_record(state, record)
    state.records.delete(window)
  }
  emit(state, 'window', { action: 'remove', window })
}
const resize_window = (state, event, root) => {
  if (root !== 0 && event.window === root) return
  const window = state.reader.window_of(event.window)
  const cached = state.reader.cache().get(window)
  const record = state.records.get(window)
  if (cached !== undefined) {
    cached.geometry = { ...cached.geometry, x: event.x, y: event.y, width: event.width, height: event.height }
  }
  if (record !== undefined) {
    record.width = event.width
    record.height = event.height
    if (cached !== undefined) record.meta = cached
  }
  if (cached !== undefined) emit(state, 'window', { action: 'update', window, meta: cached })
}
const handle_damage = (state, event, scheduled) => {
  const record = find_record(state, event)
  if (record === null) return
  const rect = damage_rect(event)
  if (rect === null || rect.w <= 0 || rect.h <= 0) return
  record.dirty.push(rect)
  scheduled.add(record)
}
const INPUT_EVENT_TYPES = Object.freeze([2, 3, 4, 5, 6, 9, 10])
const handle_event = async (state, event, scheduled, options) => {
  const type = event?.type
  if (event?.kind === 'damage' || (state.damage_first_event !== undefined && type === state.damage_first_event)) {
    return handle_damage(state, event, scheduled)
  }
  const root = root_id(state)
  if (type === 17 || type === 18) return remove_window(state, event, root)
  if (type === 22) return resize_window(state, event, root)
  if (type === 19) {
    if (root !== 0 && event.window === root) return
    return refresh_window(state, state.reader.window_of(event.window))
  }
  if (type === 28) {
    if (root !== 0 && event.window === root) return refresh_listing(state)
    return refresh_window(state, state.reader.window_of(event.window))
  }
  if (INPUT_EVENT_TYPES.includes(type)) {
    emit(state, 'input_event', event)
    return
  }
  void options
}
