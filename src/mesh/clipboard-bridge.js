// clipboard-bridge — joins the pure text clipboard service, the X11 selection
// owner/requestor and live mesh sessions: opt-in peer offers become requests,
// remote data claims the local X selection, and local X copies are offered to
// subscribed peers.

import { CAP_CLIPBOARD } from './protocol.js'
import { create_clipboard_service } from './clipboard-service.js'
import { create_x_clipboard } from './clipboard-x.js'
import { create_window, destroy_window } from 'rt:x11/wire.js'

const the_error = (error) => error
const fail = (errors, extra = {}) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)], ...extra })
const SELECTION_WINDOW_OFFSET = 0x0e0000
const DEFAULT_REFRESH_MS = 500

const clipboard_session = (session) =>
  session !== null && session !== undefined && session.phase === 'ready' &&
  session.peer?.allowClipboard === true &&
  Array.isArray(session.caps) && session.caps.includes(CAP_CLIPBOARD)

const preferred_mime = (mimes) => {
  const list = Array.isArray(mimes) ? mimes : []
  return list.includes('UTF8_STRING') ? 'UTF8_STRING' : list[0] ?? 'UTF8_STRING'
}

export const create_selection_window = async (connection, options = {}) => {
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh clipboard: an X connection with send() is required')
  }
  const root = options.root ?? connection.root ?? connection.screen?.root ?? 0
  if (!(root > 0)) return new Error('mesh clipboard: the X root window is unknown')
  const base = connection.id_base ?? 0x400000
  const window = options.window ?? ((base | (options.window_offset ?? SELECTION_WINDOW_OFFSET)) >>> 0)
  if (options.create_window === false) return { ok: true, window, created: false }
  const sent = await Promise.resolve().then(() => connection.send(create_window({
    window, parent: root, x: 0, y: 0, width: 1, height: 1, border: 0,
    background: 0, override_redirect: true, event_mask: 0,
  }))).catch(the_error)
  if (sent instanceof Error) return sent
  return { ok: true, window, created: true }
}

export const create_x_clipboard_adapter = async (connection, options = {}) => {
  if (connection === null || connection === undefined ||
      typeof connection.send !== 'function' || typeof connection.roundtrip !== 'function') {
    return new Error('mesh clipboard: an X connection with send() and roundtrip() is required')
  }
  const created = await create_selection_window(connection, options)
  if (created instanceof Error || created?.ok === false) return created
  const clipboard = create_x_clipboard({
    connection,
    window: created.window,
    allow: options.allow !== false,
    ...(options.max_bytes === undefined ? {} : { max_bytes: options.max_bytes }),
    ...(options.chunk_bytes === undefined ? {} : { chunk_bytes: options.chunk_bytes }),
  })
  if (clipboard instanceof Error) return clipboard
  const initialized = await Promise.resolve().then(() => clipboard.init()).catch(the_error)
  if (initialized instanceof Error || initialized?.ok === false) {
    if (created.created) await Promise.resolve().then(() => connection.send(destroy_window(created.window))).catch(the_error)
    return initialized instanceof Error ? initialized : new Error(initialized?.errors?.[0] ?? 'mesh clipboard init failed')
  }
  return {
    ...clipboard,
    created_window: created.created,
    window_id: created.window,
    close: async () => {
      if (created.created) {
        await Promise.resolve().then(() => connection.send(destroy_window(created.window))).catch(the_error)
      }
      return null
    },
  }
}

export const create_clipboard_bridge = (options = {}) => {
  const service = options.service ?? create_clipboard_service(options.service_options ?? {})
  const x_clipboard = options.x_clipboard ?? null
  const sessions = typeof options.sessions === 'function' ? options.sessions : () => []
  const log = typeof options.log === 'function' ? options.log : null
  const state = {
    service,
    x_clipboard,
    last_owner: new Map(),
    last_refresh: null,
    refresh_ms: Number.isInteger(options.refresh_ms) ? Math.max(0, options.refresh_ms) : DEFAULT_REFRESH_MS,
    now: typeof options.now === 'function' ? options.now : () => Date.now(),
    offs: [],
    closed: false,
  }

  const session_list = () => {
    const value = sessions()
    if (Array.isArray(value)) return value
    if (value instanceof Set || value instanceof Map) return [...value.values()]
    return []
  }

  const find_session = (peer) => session_list().find((session) => session.peer?.id === peer) ?? null

  const broadcast_offer = async (selection) => {
    const offered = service.offer(selection)
    if (offered.ok === false) return { ok: false, sent: [], errors: offered.errors }
    const mimes = offered.mimes
    const sent = []
    const errors = []
    for (const session of session_list()) {
      if (!clipboard_session(session)) continue
      const result = await Promise.resolve()
        .then(() => session.send_clipboard_offer({ selection, mimes }))
        .catch(the_error)
      if (result instanceof Error || result?.ok === false) {
        errors.push(...(result?.errors ?? [result?.message ?? 'clipboard offer failed']))
      } else {
        sent.push(session.peer.id)
      }
    }
    if (errors.length > 0 && log !== null) log('clipboard_offer', { selection, errors })
    return { ok: errors.length === 0, sent, errors, mimes }
  }

  const on_x_local_data = async (result) => {
    if (result === null || typeof result !== 'object' || typeof result.text !== 'string') return fail(['invalid clipboard data'])
    const stored = service.set_local_text({
      selection: result.selection ?? 'CLIPBOARD',
      mime: result.mime ?? 'UTF8_STRING',
      text: result.text,
    })
    if (stored.ok === false) return stored
    const broadcast = await broadcast_offer(result.selection ?? 'CLIPBOARD')
    return { ...stored, broadcast }
  }

  const set_local_text = async (request = {}) => {
    const stored = service.set_local_text(request)
    if (stored.ok === false) return stored
    const selection = stored.selection ?? request.selection ?? 'CLIPBOARD'
    let published = null
    if (x_clipboard !== null) {
      published = await Promise.resolve()
        .then(() => x_clipboard.publish({ selection, mime: stored.mime ?? request.mime ?? 'UTF8_STRING', text: request.text }))
        .catch(the_error)
      if (published instanceof Error || published?.ok === false) {
        return fail(published?.errors ?? published?.message ?? ['clipboard X publish failed'], { selection })
      }
    }
    const broadcast = await broadcast_offer(selection)
    return { ...stored, ...(published === null ? {} : { published: true }), broadcast }
  }

  const on_offer = async (request = {}) => {
    const offered = service.on_offer(request)
    if (offered.ok === false) return offered
    const session = find_session(request.peer)
    if (session === null || !clipboard_session(session)) return { ...offered, requested: false }
    const mime = preferred_mime(request.mimes)
    const requested = await Promise.resolve()
      .then(() => session.send_clipboard_request({ selection: request.selection, mime }))
      .catch(the_error)
    if (requested instanceof Error || requested?.ok === false) {
      return {
        ...offered,
        requested: false,
        request_error: requested?.message ?? requested?.errors?.[0] ?? 'clipboard request failed',
      }
    }
    return { ...offered, requested: true, mime }
  }

  const on_request = (request = {}) => service.on_request(request)

  const on_data = async (request = {}) => {
    const stored = service.on_data(request)
    if (stored.ok === false) return stored
    let published = null
    if (x_clipboard !== null) {
      published = await Promise.resolve().then(() => x_clipboard.publish({
        selection: request.selection,
        mime: request.mime,
        text: request.data,
      })).catch(the_error)
      if (published instanceof Error || published?.ok === false) {
        return { ...stored, published: false, x_error: published?.message ?? published?.errors?.[0] ?? 'clipboard X publish failed' }
      }
      return { ...stored, published: true }
    }
    return stored
  }

  const handle_events = async (events) => {
    if (x_clipboard === null || typeof x_clipboard.handle_event !== 'function') return { ok: true, results: [] }
    const results = []
    for (const event of Array.isArray(events) ? events : []) {
      const result = await Promise.resolve().then(() => x_clipboard.handle_event(event)).catch(the_error)
      results.push(result instanceof Error ? fail([result.message]) : result)
    }
    return { ok: results.every((result) => result === null || result?.ok !== false), results }
  }

  const refresh = async (request = {}) => {
    if (x_clipboard === null || typeof x_clipboard.owner !== 'function') return { ok: true, requested: false, skipped: true }
    const at = state.now()
    if (request.force !== true && state.last_refresh !== null && at - state.last_refresh < state.refresh_ms) {
      return { ok: true, requested: false, skipped: true }
    }
    state.last_refresh = at
    const selection = request.selection ?? 'CLIPBOARD'
    const owner = await Promise.resolve().then(() => x_clipboard.owner(selection)).catch(the_error)
    if (owner instanceof Error || owner?.ok === false) {
      return fail(owner?.errors ?? owner?.message ?? ['clipboard owner query failed'])
    }
    if (owner.self === true || owner.owner === 0) {
      if (owner.owner === 0) state.last_owner.delete(selection)
      return { ok: true, requested: false, owner: owner.owner }
    }
    if (state.last_owner.get(selection) === owner.owner) return { ok: true, requested: false, owner: owner.owner }
    state.last_owner.set(selection, owner.owner)
    const requested = await Promise.resolve()
      .then(() => x_clipboard.request({ selection, target: request.target ?? 'UTF8_STRING' }))
      .catch(the_error)
    if (requested instanceof Error || requested?.ok === false) {
      return fail(requested?.errors ?? requested?.message ?? ['clipboard request failed'])
    }
    return { ok: true, requested: true, owner: owner.owner }
  }

  if (x_clipboard !== null && typeof x_clipboard.on === 'function') {
    const off = x_clipboard.on('data', (result) => {
      Promise.resolve().then(() => on_x_local_data(result)).catch(the_error)
    })
    if (typeof off === 'function') state.offs.push(off)
  }

  const close = async () => {
    if (state.closed) return { ok: true }
    state.closed = true
    for (const off of state.offs.splice(0)) await Promise.resolve().then(() => off()).catch(the_error)
    if (x_clipboard !== null && typeof x_clipboard.close === 'function') {
      await Promise.resolve().then(() => x_clipboard.close()).catch(the_error)
    }
    return { ok: true }
  }

  return {
    service,
    x_clipboard,
    allow_peer: (peer, allowed = true) => service.allow_peer(peer, allowed),
    peer_allowed: (peer) => service.peer_allowed(peer),
    offer: (selection = 'CLIPBOARD') => service.offer(selection),
    text: (selection = 'CLIPBOARD') => service.text(selection),
    offers: () => service.offers(),
    on: (event, handler) => service.on(event, handler),
    set_local_text,
    on_local_data: on_x_local_data,
    handle_events,
    refresh,
    broadcast_offer,
    close,
    on_offer,
    on_request,
    on_data,
  }
}
