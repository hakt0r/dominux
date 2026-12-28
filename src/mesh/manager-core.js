import { attempt, attempt_or, the_error } from '../async.js'
import { fail } from './result.js'
import { decode_token } from './config.js'
export const MAX_EVENTS = 200
export const emit = (state, event, value) => state.emitter.emit(event, value)
export const log_event = (state, kind, fields = {}) => {
  const entry = { at: Date.now(), kind, ...fields }
  state.events.push(entry)
  if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS)
  if (typeof state.options.log === 'function') state.options.log(kind, fields)
  return entry
}
export const list_source = async (source, context) => {
  if (source === null || typeof source.list_windows !== 'function') return []
  const raw = await attempt(() => source.list_windows(context))
  return Array.isArray(raw) ? raw : []
}
export const get_meta = async (source, window, context) => {
  if (source === null || typeof source.meta !== 'function') return null
  const meta = await attempt(() => source.meta(window, context))
  return meta !== null && !(meta instanceof Error) ? meta : null
}
export const share_allows = (state, window, peer_id) => {
  const share = state.shares.get(window)
  if (share === undefined) return false
  if (share.peers === null) return true
  return typeof peer_id === 'string' && share.peers.has(peer_id)
}
const shared_can_subscribe = async (state, window, context) => {
  if (!share_allows(state, window, context.peer)) return false
  if (typeof state.source.can_subscribe !== 'function') return get_meta(state.source, window, context) !== null
  const allowed = await attempt_or(() => state.source.can_subscribe(window, context), false)
  return allowed === true
}
const shared_subscribe = async (state, request) => {
  if (!share_allows(state, request.window, request.peer)) return fail([`window not shared: ${request.window}`])
  if (typeof state.source.subscribe !== 'function') return { ok: true }
  const result = await attempt(() => state.source.subscribe(request))
  return result instanceof Error ? fail([result.message]) : result
}
const shared_unsubscribe = async (state, request) => {
  if (typeof state.source.unsubscribe !== 'function') return { ok: true }
  const result = await attempt(() => state.source.unsubscribe(request))
  return result instanceof Error ? fail([result.message]) : result
}
export const create_shared_source = (state) => ({
  list_windows: async (context = {}) => {
    const windows = await list_source(state.source, context)
    return windows.filter((meta) => share_allows(state, meta.window, context.peer))
  },
  meta: async (
    window,
    context = {},
  ) => (share_allows(state, window, context.peer) ? get_meta(state.source, window, context) : null),
  can_subscribe: (window, context = {}) => shared_can_subscribe(state, window, context),
  subscribe: (request = {}) => shared_subscribe(state, request),
  unsubscribe: (request = {}) => shared_unsubscribe(state, request),
  is_subscribed: (
    window,
    peer,
  ) => (typeof state.source.is_subscribed === 'function' ? state.source.is_subscribed(window, peer) : false),
})
export const resolve_peer_token = (state, peer_id) => {
  const config = state.config.peers[peer_id]
  if (config === undefined) return null
  const decoded = decode_token(config.token)
  return decoded.ok ? decoded.bytes : null
}
export const peer_policy = (state, peer_id) => {
  const config = state.config.peers[peer_id]
  return config === undefined
    ? { allow_input: false, allow_clipboard: false }
    : { allow_input: config.allow_input === true, allow_clipboard: config.allow_clipboard === true }
}
export const sync_proxies = (state, session) => {
  if (typeof state.proxy.get !== 'function') return
  const windows = new Map(session.remote_windows.map((meta) => [meta.window, meta]))
  for (const [window, view] of state.views) {
    if (view.session !== session) continue
    const meta = windows.get(window)
    if (meta === undefined) continue
    const current = state.proxy.get(window)
    if (current !== null && current !== undefined && typeof state.proxy.update === 'function') {
      Promise.resolve(state.proxy.update({ meta, peer: view.peer })).catch(the_error)
    }
  }
}
export const cleanup_session = async (state, session, info) => {
  state.all_sessions.delete(session)
  const peer_id = session.peer.id
  if (state.sessions.get(peer_id) === session) state.sessions.delete(peer_id)
  for (const [window, view] of [...state.views]) {
    if (view.session !== session) continue
    state.views.delete(window)
    await Promise.resolve(state.proxy.close({ window })).catch(the_error)
    emit(state, 'close_view', { window, peer: view.peer })
  }
  log_event(state, 'peer_close', { peer: peer_id, reason: info?.reason ?? 'closed' })
  emit(state, 'peer_close', { peer: peer_id, reason: info?.reason ?? 'closed' })
}
export const window_of_event = (info) => (typeof info?.window === 'string' ? info.window : info?.window?.window ?? null)
export const close_session_safe = (session) => attempt(() => session.close())
