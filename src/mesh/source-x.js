import { attempt, attempt_or } from '../async.js'
import { add_handler } from './handlers.js'
import { fail } from './result.js'
import { guard_direct_scanout } from './capture.js'
import { create_window_reader } from './x-windows.js'
import { cleanup_record, init_state, make_pump } from './source-x-support.js'
import { subscribe_window, unsubscribe_window } from './source-x-subscribe.js'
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
const source_state = (options, connection, reader, host, display) => ({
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
})
const start_pump = (state, connection, pump, pump_options = {}) => {
  if (state.timer !== null) return { ok: true }
  if (typeof connection.pump !== 'function') return fail(['the X connection cannot pump events'])
  const interval = Number.isInteger(pump_options.interval_ms) ? pump_options.interval_ms : 16
  state.timer = setInterval(() => {
    attempt(() => pump())
  }, interval)
  return { ok: true, interval_ms: interval }
}
const stop_pump = (state) => {
  if (state.timer === null) return { ok: true }
  clearInterval(state.timer)
  state.timer = null
  return { ok: true }
}
const destroy_source = async (state) => {
  stop_pump(state)
  for (const record of state.records.values()) await cleanup_record(state, record)
  state.records.clear()
  return { ok: true }
}
const can_subscribe_window = async (options, reader, window, context = {}) => {
  if (typeof options.can_subscribe === 'function') {
    return await attempt_or(() => options.can_subscribe(window, context), false) === true
  }
  return (await reader.meta(window, context)) !== null
}
const guard_window = async (state, reader, connection, window) => {
  await state.init()
  const xid = reader.xid_of(window)
  if (xid === null) return fail(['window not found'])
  return guard_direct_scanout(connection, state.atoms ?? {}, xid)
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
  const state = source_state(options, connection, reader, host, display)
  state.init = () => init_state(state)
  const pump = make_pump(state)
  return {
    list_windows: (context = {}) => attempt(() => reader.list(context)),
    meta: (window, context = {}) => reader.meta(window, context),
    can_subscribe: (window, context = {}) => can_subscribe_window(options, reader, window, context),
    subscribe: (request = {}) => subscribe_window(state, options, reader, connection, request),
    unsubscribe: (request = {}) => unsubscribe_window(state, request),
    pump,
    start: (pump_options = {}) => start_pump(state, connection, pump, pump_options),
    stop: () => stop_pump(state),
    destroy: () => destroy_source(state),
    on: (event, handler) => add_handler(state, event, handler),
    direct_scanout_guard: options.guard_direct_scanout !== false,
    guard_window: (window) => guard_window(state, reader, connection, window),
    atoms: () => state.atoms,
    records: () => [...state.records.values()],
    damage_flags: () => ({ major: state.damage_major, first_event: state.damage_first_event }),
  }
}
