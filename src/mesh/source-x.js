// source-x — the X-backed mesh source provider. Enumeration and metadata come
// from x-windows; DAMAGE subscriptions and GetImage frames from capture.

import {
  EVENT_MASK,
  damage_query_version,
  damage_query_version_reply,
  parse_event,
  query_extension,
  query_extension_reply,
  select_input,
} from 'rt:x11/wire.js'
import { frame as frame_message } from './protocol.js'
import { create_window_reader } from './x-windows.js'
import {
  capture_rects,
  coalesce_rects,
  create_damage,
  damage_rect,
  destroy_damage,
  guard_direct_scanout,
  subtract_damage,
  tile_rects,
  verify_direct_scanout_guard,
  verify_readback,
} from './capture.js'

const the_error = (error) => error
const fail = (errors, extra = {}) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)], ...extra })

const add_handler = (state, event, handler) => {
  if (typeof handler !== 'function') return () => {}
  if (!state.handlers.has(event)) state.handlers.set(event, new Set())
  state.handlers.get(event).add(handler)
  return () => state.handlers.get(event)?.delete(handler)
}

const emit = (state, event, value) => {
  const set = state.handlers.get(event)
  if (set === undefined) return
  for (const handler of [...set]) handler(value)
}

export const x_source_of = (input = {}) => {
  const options = input ?? {}
  const raw = options.x_source ?? options.connection ?? options.x
  if (raw === undefined || raw === null) return { provider: null, error: null }
  if (raw instanceof Error) return { provider: null, error: raw }
  if (typeof raw === 'object' && typeof raw.list_windows === 'function') return { provider: raw, error: null }
  if (typeof raw !== 'object' || typeof raw.roundtrip !== 'function') {
    return { provider: null, error: new Error('mesh x source: an X connection with roundtrip() is required') }
  }
  const created = create_x_source({ ...options, connection: raw })
  return created instanceof Error ? { provider: null, error: created } : { provider: created, error: null }
}

export const augment_source_options = (options, provider) => {
  if (provider === null || provider === undefined) return options
  const merged = { ...options }
  if (typeof options.list !== 'function') merged.list = (context) => provider.list_windows(context)
  if (typeof options.meta !== 'function') merged.meta = (window, context) => provider.meta(window, context)
  if (typeof options.subscribe !== 'function') merged.subscribe = (request) => provider.subscribe(request)
  if (typeof options.unsubscribe !== 'function') merged.unsubscribe = (request) => provider.unsubscribe(request)
  if (typeof options.can_subscribe !== 'function' && typeof provider.can_subscribe === 'function') {
    merged.can_subscribe = (window, context) => provider.can_subscribe(window, context)
  }
  return merged
}

const create_record = (reader, connection, meta, window) => ({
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

const allocate_id = (state) => {
  const base = state.connection.id_base ?? 0x400000
  const id = (base | state.next_id) >>> 0
  state.next_id = (state.next_id + 1) & 0x0fffff
  if (state.next_id === 0) state.next_id = 1
  return id
}

const make_pump = (state) => async (options = {}) => {
  await state.init()
  const run = () => pump_now(state, options)
  const next = state.pump_chain.then(run, run)
  state.pump_chain = next.then(() => undefined, () => undefined)
  return next
}

const init_state = async (state) => {
  if (state.initialized) return state.atoms
  if (state.init_promise !== null) return state.init_promise
  state.init_promise = (async () => {
    await state.reader.init()
    const reply = await Promise.resolve()
      .then(() => state.connection.roundtrip(query_extension('DAMAGE')))
      .catch(the_error)
    if (reply instanceof Uint8Array && reply[0] === 1) {
      const info = query_extension_reply(reply)
      if (info.present) {
        const version = await Promise.resolve()
          .then(() => state.connection.roundtrip(damage_query_version(info.major, 1, 1)))
          .catch(the_error)
        if (version instanceof Uint8Array && version[0] === 1) {
          state.damage_version = damage_query_version_reply(version)
          state.damage_major = info.major
          state.damage_first_event = info.first_event
        }
      }
    }
    const root = state.connection.root ?? state.connection.screen?.root ?? 0
    if (root !== 0) {
      await Promise.resolve()
        .then(() => state.connection.send(select_input(root, EVENT_MASK.SUBSTRUCTURE_NOTIFY | EVENT_MASK.PROPERTY_CHANGE)))
        .catch(the_error)
    }
    state.atoms = state.reader.atoms()
    state.initialized = true
    return state.atoms
  })().catch((error) => {
    state.init_promise = null
    throw error
  })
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

const cleanup_record = async (state, record) => {
  if (record.damage_id !== 0 && state.damage_major !== 0) {
    await destroy_damage(state.connection, state.damage_major, record.damage_id)
  }
  record.damage_id = 0
  record.dirty.length = 0
}

const flush_record = async (state, record) => {
  if (record.dirty.length === 0 || record.subscribers.size === 0) return { ok: true, sent: [] }
  const dirty = coalesce_rects(record.dirty, record.width, record.height)
  record.dirty.length = 0
  const rects = state.tile_size > 0 ? tile_rects(dirty, state.tile_size, record.width, record.height) : dirty
  if (rects.length === 0) return { ok: true, sent: [] }
  const captured = await capture_rects(state.connection, record.xid, rects, {
    width: record.width,
    height: record.height,
    depth: record.depth,
    byte_order: state.connection.image_byte_order ?? 0,
  })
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
  const sent = []
  for (const [peer, callback] of record.subscribers) {
    if (typeof callback !== 'function') continue
    const result = await Promise.resolve().then(() => callback(frame)).catch(the_error)
    sent.push({ peer, result })
  }
  if (record.damage_id !== 0 && state.damage_major !== 0) {
    const subtracted = await subtract_damage(state.connection, state.damage_major, record.damage_id)
    if (subtracted instanceof Error) sent.push({ peer: null, result: subtracted })
  }
  return { ok: true, frame, rects: captured.rects, sent }
}

const schedule_capture = (state, record) => {
  if (record.capture !== null) return record.capture
  record.capture = (async () => {
    const results = []
    while (record.dirty.length > 0 && record.subscribers.size > 0) {
      const result = await flush_record(state, record)
      results.push(result)
      if (result.ok === false) break
    }
    return results
  })().finally(() => {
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
    else if (JSON.stringify(prior) !== JSON.stringify(meta)) emit(state, 'window', { action: 'update', window: key, meta })
  }
  for (const key of before.keys()) if (!live.has(key)) emit(state, 'window', { action: 'remove', window: key })
}

const root_id = (state) => state.connection.root ?? state.connection.screen?.root ?? 0

const handle_event = async (state, event, scheduled, options) => {
  const type = event?.type
  if (event?.kind === 'damage' || (state.damage_first_event !== undefined && type === state.damage_first_event)) {
    const record = find_record(state, event)
    if (record === null) return
    const rect = damage_rect(event)
    if (rect === null || rect.w <= 0 || rect.h <= 0) return
    record.dirty.push(rect)
    scheduled.add(record)
    return
  }
  const root = root_id(state)
  if (type === 17 || type === 18) {
    if (root !== 0 && event.window === root) return
    const window = state.reader.window_of(event.window)
    state.reader.cache().delete(window)
    const record = state.records.get(window)
    if (record !== undefined) {
      await cleanup_record(state, record)
      state.records.delete(window)
    }
    emit(state, 'window', { action: 'remove', window })
    return
  }
  if (type === 22) {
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
    return
  }
  if (type === 19) {
    if (root !== 0 && event.window === root) return
    const window = state.reader.window_of(event.window)
    await refresh_window(state, window)
    return
  }
  if (type === 28) {
    if (root !== 0 && event.window === root) {
      await refresh_listing(state)
      return
    }
    const window = state.reader.window_of(event.window)
    await refresh_window(state, window)
    return
  }
  if (type === 2 || type === 3 || type === 4 || type === 5 || type === 6 || type === 9 || type === 10) {
    emit(state, 'input_event', event)
    return
  }
  void options
}

const pump_now = async (state, options = {}) => {
  let events = []
  if (Array.isArray(options.events)) events = options.events
  else if (typeof state.connection.pump === 'function') {
    const raw = await Promise.resolve()
      .then(() => state.connection.pump({ damage_first_event: state.damage_first_event }))
      .catch(the_error)
    if (raw instanceof Error) return fail(raw.message)
    events = Array.isArray(raw) ? raw : []
  }
  const scheduled = new Set()
  const normalized = events.map((event) => normalize_event(state, event, options))
  for (const event of normalized) await handle_event(state, event, scheduled, options)
  const frames = []
  const errors = []
  for (const record of scheduled) {
    const results = await schedule_capture(state, record)
    for (const result of Array.isArray(results) ? results : [results]) {
      if (result.ok === false) errors.push(...(result.errors ?? ['capture failed']))
      else if (result.frame !== undefined) frames.push(result.frame)
    }
  }
  return { ok: errors.length === 0, received: normalized, frames, errors }
}

export const create_x_source = (input = {}) => {
  const options = input ?? {}
  const connection = options.connection ?? options.x ?? null
  if (connection === null || typeof connection.roundtrip !== 'function') {
    return new Error('mesh x source: an X connection with roundtrip() is required')
  }
  const host = options.host ?? 'desktop'
  const display = options.display ?? ':1'
  const reader = create_window_reader({
    connection,
    host,
    display,
    include_override_redirect: options.include_override_redirect,
  })
  const state = {
    connection,
    reader,
    host,
    display,
    atoms: null,
    initialized: false,
    init_promise: null,
    damage_major: 0,
    damage_version: null,
    damage_first_event: undefined,
    next_id: options.id_start ?? 0x0d0000,
    tile_size: Number.isInteger(options.tile_size) && options.tile_size > 0 ? options.tile_size : 0,
    records: new Map(),
    handlers: new Map(),
    timer: null,
    pump_chain: Promise.resolve(),
    init: () => init_state(state),
  }

  const subscribe = async (request = {}) => {
    await state.init()
    const meta = await reader.meta(request.window)
    if (meta === null) return fail([`window not found: ${request.window}`])
    const xid = reader.xid_of(request.window)
    if (xid === null) return fail([`window not found: ${request.window}`])
    let record = state.records.get(request.window)
    const created_record = record === undefined
    if (created_record) {
      record = create_record(reader, connection, meta, request.window)
      state.records.set(request.window, record)
    }
    const discard = async () => {
      if (!created_record) return
      await cleanup_record(state, record)
      state.records.delete(request.window)
    }
    record.meta = meta
    record.width = meta.geometry.width
    record.height = meta.geometry.height
    if (state.damage_major !== 0 && record.damage_id === 0) {
      const id = allocate_id(state)
      const damage = await create_damage(connection, state.damage_major, { damage: id, drawable: xid, level: 0 })
      if (damage instanceof Error) {
        await discard()
        return fail([damage.message])
      }
      record.damage_id = id
    }
    const selected = await Promise.resolve()
      .then(() => connection.send(select_input(xid, EVENT_MASK.STRUCTURE_NOTIFY | EVENT_MASK.PROPERTY_CHANGE)))
      .catch(the_error)
    if (selected instanceof Error) {
      await discard()
      return fail([selected.message])
    }
    if (options.guard_direct_scanout !== false && record.guarded !== true) {
      const guarded = await guard_direct_scanout(connection, state.atoms ?? {}, xid)
      if (guarded instanceof Error) {
        await discard()
        return fail([guarded.message])
      }
      record.guarded = guarded?.guarded === true
      if (options.verify_guard === true && record.guarded) {
        const verified = await verify_direct_scanout_guard(connection, state.atoms ?? {}, xid)
        if (verified instanceof Error || verified?.ok === false) {
          await discard()
          return fail(verified?.errors ?? [verified?.message ?? 'direct-scanout guard verification failed'])
        }
      }
    }
    const rects = [{ x: 0, y: 0, w: record.width, h: record.height }]
    let readback = null
    if (options.verify_readback === true) {
      readback = await verify_readback(connection, xid, rects[0], {
        width: record.width,
        height: record.height,
        depth: record.depth,
        byte_order: connection.image_byte_order ?? 0,
        compare: options.compare_readback === true,
      })
      if (readback instanceof Error) {
        await discard()
        return fail([readback.message])
      }
    }
    const captured = await capture_rects(connection, xid, rects, {
      width: record.width,
      height: record.height,
      depth: record.depth,
      byte_order: connection.image_byte_order ?? 0,
    })
    if (captured instanceof Error) {
      await discard()
      return fail([captured.message])
    }
    const peer = request.peer ?? ''
    record.subscribers.set(peer, typeof request.send_frame === 'function' ? request.send_frame : null)
    record.serial += 1
    const frame = frame_message({
      window: request.window,
      serial: record.serial,
      width: record.width,
      height: record.height,
      format: 'bgra8888',
      full: true,
      rects: captured.rects,
      payload: captured.payload,
    })
    return {
      ok: true, window: request.window, meta, frame, subscribed: true,
      direct_scanout_guard: record.guarded,
      ...(readback === null ? {} : { readback_verified: readback.ok, readback_bytes: readback.bytes }),
    }
  }

  const unsubscribe = async (request = {}) => {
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

  const pump = make_pump(state)

  const start = (pump_options = {}) => {
    if (state.timer !== null) return { ok: true }
    if (typeof connection.pump !== 'function') return fail(['the X connection cannot pump events'])
    const interval = Number.isInteger(pump_options.interval_ms) ? pump_options.interval_ms : 16
    state.timer = setInterval(() => { pump().catch(the_error) }, interval)
    return { ok: true, interval_ms: interval }
  }

  const stop = () => {
    if (state.timer === null) return { ok: true }
    clearInterval(state.timer)
    state.timer = null
    return { ok: true }
  }

  const destroy = async () => {
    stop()
    for (const record of state.records.values()) await cleanup_record(state, record)
    state.records.clear()
    return { ok: true }
  }

  return {
    list_windows: (context = {}) => reader.list(context).then((windows) => windows, the_error),
    meta: (window, context = {}) => reader.meta(window, context),
    can_subscribe: async (window, context = {}) => {
      if (typeof options.can_subscribe === 'function') {
        return Promise.resolve().then(() => options.can_subscribe(window, context)).catch(() => false) === true
      }
      return (await reader.meta(window, context)) !== null
    },
    subscribe,
    unsubscribe,
    pump,
    start,
    stop,
    destroy,
    on: (event, handler) => add_handler(state, event, handler),
    direct_scanout_guard: options.guard_direct_scanout !== false,
    guard_window: async (window) => {
      await state.init()
      const xid = reader.xid_of(window)
      if (xid === null) return fail(['window not found'])
      return guard_direct_scanout(connection, state.atoms ?? {}, xid)
    },
    atoms: () => state.atoms,
    records: () => [...state.records.values()],
    damage_flags: () => ({ major: state.damage_major, first_event: state.damage_first_event }),
  }
}
