// source — local X window enumeration and damage subscription. The memory
// provider keeps Wave 2 behavior; `create_x_source` drives a real/injectable
// X connection: top-level window metadata, DAMAGE + GetImage frames, coalesced
// damage rectangles and a direct-scanout guard.

import { validate_window_meta } from './protocol.js'
import { augment_source_options, x_source_of } from './source-x.js'

export { is_window_id, make_window_id, parse_window_id, normalize_display } from './window-id.js'
export { create_x_source } from './source-x.js'

const WINDOW_ID = /^[^/\s]+\/[^/\s]+\/0x[0-9a-fA-F]+$/
const the_error = (error) => error

export const is_window_ref = (value) => typeof value === 'string' && WINDOW_ID.test(value)

const normalize_windows = (raw) => {
  if (!Array.isArray(raw)) return []
  const windows = []
  for (const item of raw) {
    const checked = validate_window_meta(item)
    if (checked.ok) windows.push(checked.window)
  }
  return windows
}

const subscriptions_of = (state, window) => state.subscriptions.get(window) ?? new Set()

const record_subscription = (state, window, peer) => {
  const peers = subscriptions_of(state, window)
  peers.add(peer ?? '')
  state.subscriptions.set(window, peers)
}

const drop_subscription = (state, window, peer) => {
  const peers = subscriptions_of(state, window)
  if (peer === undefined || peer === null) state.subscriptions.delete(window)
  else {
    peers.delete(peer)
    if (peers.size === 0) state.subscriptions.delete(window)
  }
}

const call_provider = async (fn, args, fallback) => {
  if (typeof fn !== 'function') return fallback
  const result = await Promise.resolve().then(() => fn(...args)).catch(the_error)
  return result instanceof Error ? { ok: false, errors: [result.message] } : result
}

const list_windows = async (state, context) => {
  const raw = await call_provider(state.options.list, [context], [...state.windows.values()])
  if (raw instanceof Error) return raw
  if (!Array.isArray(raw)) return raw?.ok === false ? raw : []
  return normalize_windows(raw)
}

const meta_of = async (state, window, context) => {
  const provided = await call_provider(state.options.meta, [window, context], null)
  if (provided instanceof Error || (provided !== null && provided?.ok === false)) return null
  if (provided !== null && provided !== undefined) {
    const checked = validate_window_meta(provided)
    return checked.ok ? checked.window : null
  }
  const stored = state.windows.get(window)
  if (stored !== undefined) {
    const checked = validate_window_meta(stored)
    return checked.ok ? checked.window : null
  }
  if (typeof state.options.list !== 'function') return null
  const listed = await call_provider(state.options.list, [context], [])
  if (!Array.isArray(listed)) return null
  const found = normalize_windows(listed).find((item) => item.window === window)
  return found ?? null
}

const default_subscribe = async (state, request) => {
  const meta = await meta_of(state, request.window, { peer: request.peer })
  if (meta === null) return { ok: false, errors: [`window not found: ${request.window}`] }
  record_subscription(state, request.window, request.peer)
  return { ok: true, window: request.window, meta, subscribed: true }
}

const default_unsubscribe = (state, request) => {
  drop_subscription(state, request.window, request.peer)
  return { ok: true, window: request.window, unsubscribed: true }
}

const provider_methods = (provider) => ({
  list: (context) => provider.list_windows(context),
  meta: (window, context) => provider.meta(window, context),
  subscribe: (request) => provider.subscribe(request),
  unsubscribe: (request) => provider.unsubscribe(request),
})

export const create_source = (input = {}) => {
  const options = input ?? {}
  const x_source = x_source_of(options)
  const provider = x_source.error === null || x_source.error === undefined ? x_source.provider ?? null : null
  const merged = augment_source_options(options, provider)
  const state = {
    options: merged,
    x_source: provider,
    x_error: x_source.error ?? null,
    windows: new Map(),
    subscriptions: new Map(),
  }
  state.handlers = new Map()
  for (const meta of normalize_windows(merged.windows ?? [])) state.windows.set(meta.window, meta)
  const source = {
    async list_windows(context = {}) {
      return list_windows(state, context)
    },
    async meta(window, context = {}) {
      return meta_of(state, window, context)
    },
    async can_subscribe(window, context = {}) {
      if (typeof merged.can_subscribe === 'function') {
        const allowed = await Promise.resolve().then(() => merged.can_subscribe(window, context)).catch(() => false)
        return allowed === true
      }
      const meta = await meta_of(state, window, context)
      return meta !== null
    },
    async subscribe(request = {}) {
      const result = typeof merged.subscribe === 'function'
        ? await call_provider(merged.subscribe, [{ ...request, state }], null)
        : await default_subscribe(state, request)
      if (!result || result.ok === false) return result ?? { ok: false, errors: ['subscribe failed'] }
      record_subscription(state, request.window, request.peer)
      emit_handlers(state, 'subscribe', request)
      return result
    },
    async unsubscribe(request = {}) {
      const result = typeof merged.unsubscribe === 'function'
        ? await call_provider(merged.unsubscribe, [{ ...request, state }], null)
        : default_unsubscribe(state, request)
      if (!result || result.ok === false) return result ?? { ok: false, errors: ['unsubscribe failed'] }
      drop_subscription(state, request.window, request.peer)
      emit_handlers(state, 'unsubscribe', request)
      return result
    },
    is_subscribed(window, peer) {
      const peers = state.subscriptions.get(window)
      if (peers === undefined) return false
      return peer === undefined || peer === null ? peers.size > 0 : peers.has(peer)
    },
    subscribers(window) {
      return [...subscriptions_of(state, window)]
    },
    set_windows(list) {
      state.windows = new Map()
      for (const meta of normalize_windows(list)) state.windows.set(meta.window, meta)
      return { ok: true, windows: [...state.windows.values()] }
    },
    on(event, handler) {
      return add_handler(state, event, handler)
    },
  }
  if (provider !== null && provider !== undefined) {
    source.x_source = provider
    source.pump = (options) => provider.pump(options)
    source.start = (options) => provider.start(options)
    source.stop = () => provider.stop()
    source.destroy = () => provider.destroy()
    source.direct_scanout_guard = provider.direct_scanout_guard === true
    source.guard_window = (window) => provider.guard_window(window)
    for (const event of ['window', 'input_event']) {
      if (typeof provider.on === 'function') {
        provider.on(event, (value) => emit_handlers(state, event, value))
      }
    }
  } else {
    source.direct_scanout_guard = false
  }
  source.x_error = state.x_error
  return source
}

const add_handler = (state, event, handler) => {
  if (typeof handler !== 'function') return () => {}
  if (!state.handlers.has(event)) state.handlers.set(event, new Set())
  state.handlers.get(event).add(handler)
  return () => state.handlers.get(event)?.delete(handler)
}

const emit_handlers = (state, event, value) => {
  const set = state.handlers?.get(event)
  if (set === undefined) return
  for (const handler of [...set]) handler(value)
}

export const create_memory_source = (windows = []) => create_source({ windows })

export { provider_methods }
