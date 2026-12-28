// manager — owns the TCP listener, configured outbound peers, active sessions,
// share policy and the view table behind the control socket and CLI.

import { CAPABILITIES } from './protocol.js'
import { decode_token, parse_host_port, validate_config, validate_bind_host } from './config.js'
import { connect_to, create_listener } from './transport.js'
import { create_session } from './session.js'
import { create_source } from './source.js'
import { create_proxy } from './proxy.js'
import { create_x_proxy_backend } from './proxy-x.js'
import { create_operations } from './manager-ops.js'
import { create_input, create_input_forwarder } from './input.js'
import { create_injector } from './inject.js'
import { create_clipboard_service } from './clipboard-service.js'
import { create_clipboard_bridge } from './clipboard-bridge.js'
import { create_emitter } from './events.js'
import { create_mdns } from './mdns.js'

const the_error = (error) => error
const the_noop = () => {}
const fail = (errors) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)] })
const MAX_EVENTS = 200

const emit = (state, event, value) => state.emitter.emit(event, value)

const log_event = (state, kind, fields = {}) => {
  const entry = { at: Date.now(), kind, ...fields }
  state.events.push(entry)
  if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS)
  if (typeof state.options.log === 'function') state.options.log(kind, fields)
  return entry
}

const list_source = async (source, context) => {
  if (source === null || typeof source.list_windows !== 'function') return []
  const raw = await Promise.resolve().then(() => source.list_windows(context)).catch(the_error)
  return Array.isArray(raw) ? raw : []
}

const get_meta = async (source, window, context) => {
  if (source === null || typeof source.meta !== 'function') return null
  const meta = await Promise.resolve().then(() => source.meta(window, context)).catch(() => null)
  return meta !== null && !(meta instanceof Error) ? meta : null
}

const share_allows = (state, window, peer_id) => {
  const share = state.shares.get(window)
  if (share === undefined) return false
  if (share.peers === null) return true
  return typeof peer_id === 'string' && share.peers.has(peer_id)
}

const create_shared_source = (state) => ({
  list_windows: async (context = {}) => {
    const windows = await list_source(state.source, context)
    return windows.filter((meta) => share_allows(state, meta.window, context.peer))
  },
  meta: async (window, context = {}) => (share_allows(state, window, context.peer) ? get_meta(state.source, window, context) : null),
  can_subscribe: async (window, context = {}) => {
    if (!share_allows(state, window, context.peer)) return false
    if (typeof state.source.can_subscribe !== 'function') return get_meta(state.source, window, context) !== null
    const allowed = await Promise.resolve().then(() => state.source.can_subscribe(window, context)).catch(() => false)
    return allowed === true
  },
  subscribe: async (request = {}) => {
    if (!share_allows(state, request.window, request.peer)) return fail([`window not shared: ${request.window}`])
    if (typeof state.source.subscribe !== 'function') return { ok: true }
    const result = await Promise.resolve().then(() => state.source.subscribe(request)).catch(the_error)
    return result instanceof Error ? fail([result.message]) : result
  },
  unsubscribe: async (request = {}) => {
    if (typeof state.source.unsubscribe !== 'function') return { ok: true }
    const result = await Promise.resolve().then(() => state.source.unsubscribe(request)).catch(the_error)
    return result instanceof Error ? fail([result.message]) : result
  },
  is_subscribed: (window, peer) => (typeof state.source.is_subscribed === 'function' ? state.source.is_subscribed(window, peer) : false),
})

const resolve_peer_token = (state, peer_id) => {
  const config = state.config.peers[peer_id]
  if (config === undefined) return null
  const decoded = decode_token(config.token)
  return decoded.ok ? decoded.bytes : null
}

const peer_policy = (state, peer_id) => {
  const config = state.config.peers[peer_id]
  return config === undefined
    ? { allow_input: false, allow_clipboard: false }
    : { allow_input: config.allow_input === true, allow_clipboard: config.allow_clipboard === true }
}

const sync_proxies = (state, session) => {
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

const cleanup_session = async (state, session, info) => {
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

const window_of_event = (info) => (typeof info?.window === 'string' ? info.window : info?.window?.window ?? null)

const attach_session = (state, session) => {
  state.all_sessions.add(session)
  session.on('ready', (info) => {
    state.sessions.set(info.peer, session)
    log_event(state, 'ready', { peer: info.peer, role: info.role, caps: info.caps })
    emit(state, 'peer_ready', info)
  })
  session.on('window_list', (info) => {
    emit(state, 'window_list', info)
    sync_proxies(state, session)
  })
  session.on('window', (info) => {
    emit(state, 'window', info)
    if (info?.action === 'remove') {
      const window = window_of_event(info)
      const view = window === null ? undefined : state.views.get(window)
      if (view !== undefined && view.session === session) {
        state.views.delete(window)
        Promise.resolve(state.proxy.close({ window })).catch(the_error)
        emit(state, 'close_view', { window, peer: view.peer })
      }
      return
    }
    sync_proxies(state, session)
  })
  session.on('input', (info) => emit(state, 'input', info))
  session.on('clipboard', (info) => emit(state, 'clipboard', info))
  session.on('error', (info) => {
    log_event(state, 'error', { peer: info?.peer ?? null, errors: info?.errors ?? [info?.message ?? 'error'] })
    emit(state, 'error', info)
  })
  session.on('close', (info) => cleanup_session(state, session, info))
  return session
}

const wait_ready = (session, timeout_ms) => {
  if (session.phase === 'ready') return Promise.resolve(session)
  if (session.phase === 'failed' || session.closed) return Promise.resolve(new Error(session.last_error ?? 'mesh session failed'))
  return new Promise((resolve) => {
    let timer = null
    let off_ready = the_noop
    let off_close = the_noop
    let off_error = the_noop
    const finish = (value) => {
      if (timer !== null) clearTimeout(timer)
      off_ready()
      off_close()
      off_error()
      resolve(value)
    }
    timer = setTimeout(() => finish(new Error(`mesh: handshake with ${session.peer.id || 'peer'} timed out`)), timeout_ms)
    off_ready = session.on('ready', () => finish(session))
    off_close = session.on('close', (info) => finish(new Error(session.last_error ?? `mesh: connection closed (${info?.reason ?? 'closed'}) before ready`)))
    off_error = session.on('error', (info) => {
      if (session.phase !== 'failed') return
      finish(new Error(session.last_error ?? info?.errors?.[0] ?? 'mesh session failed'))
    })
  })
}

const connect_peer = async (state, name) => {
  if (state.stopped) return new Error('mesh manager is stopped')
  const config = state.config.peers[name]
  if (config === undefined) return new Error(`mesh: unknown peer ${name}`)
  const address = parse_host_port(config.address)
  if (address === null) return new Error(`mesh: peer ${name} has an invalid address`)
  const token = decode_token(config.token)
  if (!token.ok) return new Error(`mesh: peer ${name}: ${token.errors[0]}`)
  const connection = await connect_to({
    ops: state.options.ops,
    host: address.host,
    port: address.port,
    timeout_ms: state.connect_timeout_ms,
    max_queue_bytes: state.max_queue_bytes,
  })
  if (connection instanceof Error) return connection
  if (state.stopped) {
    await connection.close({ drain: false })
    return new Error('mesh manager is stopped')
  }
  const session = create_session({
    role: 'client',
    id: state.id,
    display: state.display,
    connection,
    caps: state.caps,
    token: token.bytes,
    expected_peer_id: name,
    policy_for: () => peer_policy(state, name),
    source: state.shared_source,
    proxy: state.proxy,
    input: state.input,
    clipboard: state.clipboard,
    random: state.random,
    subtle: state.subtle,
    seen_nonces: state.seen_nonces,
  })
  if (session instanceof Error) {
    await connection.close({ drain: false })
    return session
  }
  attach_session(state, session)
  session.start()
  const ready = await wait_ready(session, state.connect_timeout_ms)
  if (ready instanceof Error) {
    log_event(state, 'connect_failed', { peer: name, error: ready.message })
    return ready
  }
  log_event(state, 'connected', { peer: name, address: config.address })
  return session
}

const ensure_peer = (state, name) => {
  if (state.stopped) return Promise.resolve(new Error('mesh manager is stopped'))
  if (typeof name !== 'string' || name === '') return Promise.resolve(new Error('mesh: peer name is required'))
  if (!Object.hasOwn(state.config.peers, name)) return Promise.resolve(new Error(`mesh: unknown peer ${name}`))
  const current = state.sessions.get(name)
  if (current !== undefined && current.phase === 'ready') return Promise.resolve(current)
  const pending = state.outbound.get(name)
  if (pending !== undefined) return pending
  let run = null
  run = connect_peer(state, name).catch(the_error).finally(() => {
    if (state.outbound.get(name) === run) state.outbound.delete(name)
  })
  state.outbound.set(name, run)
  return run
}

const accept_connection = (state, connection) => {
  if (state.stopped) {
    connection.close({ drain: false }).catch(the_noop)
    return
  }
  const session = create_session({
    role: 'server',
    id: state.id,
    display: state.display,
    connection,
    caps: state.caps,
    resolve_token: (peer_id) => resolve_peer_token(state, peer_id),
    policy_for: (peer_id) => peer_policy(state, peer_id),
    source: state.shared_source,
    proxy: state.proxy,
    input: state.input,
    clipboard: state.clipboard,
    random: state.random,
    subtle: state.subtle,
    seen_nonces: state.seen_nonces,
  })
  if (session instanceof Error) {
    connection.close({ drain: false }).catch(the_noop)
    log_event(state, 'error', { errors: [session.message] })
    return
  }
  attach_session(state, session)
  log_event(state, 'accepted', { remote: connection.remote })
  session.start()
}

const close_session_safe = (session) => Promise.resolve().then(() => session.close()).catch(the_error)

const stop_mdns = async (state) => {
  if (state.mdns === null || state.mdns.closed === true) return
  state.mdns.closed = true
  await Promise.resolve().then(() => state.mdns.stop?.()).catch(the_error)
}

const start_mdns = async (state) => {
  if (!state.mdns_enabled) return
  if (state.mdns === null) {
    const port = state.listener?.port ?? state.options.port ?? state.mdns_port ?? 7444
    const created = create_mdns({
      id: state.config.id,
      port,
      displays: state.config.displays,
      transport: state.options.mdns_transport,
      ...(state.options.mdns_options ?? {}),
    })
    if (created instanceof Error) {
      state.mdns_error = created.message
      log_event(state, 'mdns_error', { error: created.message })
      return
    }
    state.mdns = created
  }
  const started = await Promise.resolve().then(() => state.mdns.start?.()).catch(the_error)
  if (started instanceof Error || started?.ok === false) {
    const message = started instanceof Error ? started.message : started?.errors?.[0] ?? 'mdns failed to start'
    state.mdns_error = message
    log_event(state, 'mdns_error', { error: message })
    return
  }
  log_event(state, 'mdns', { service: state.mdns.service_type ?? state.config.id, port: state.mdns.port ?? null })
}

const create_clipboard_for = (state, options) => {
  if (options.x_clipboard !== undefined && options.x_clipboard !== null) {
    return create_clipboard_bridge({
      service: options.clipboard ?? create_clipboard_service(),
      x_clipboard: options.x_clipboard,
      sessions: () => [...state.all_sessions],
      log: (kind, fields) => log_event(state, kind, fields),
      ...(options.clipboard_bridge_options ?? {}),
    })
  }
  return options.clipboard ?? create_clipboard_service()
}

const create_forwarder_for = (state, options) => {
  if (options.input_forwarder !== undefined && options.input_forwarder !== null) return options.input_forwarder
  const connection = options.input_forwarder_connection ?? options.proxy_connection ?? options.connection ?? null
  const backend = state.proxy_backend
  if (connection === null || typeof connection.pump !== 'function' || backend === null || typeof backend.remote_window !== 'function') {
    return null
  }
  return create_input_forwarder({
    connection,
    window_of: (xid) => backend.remote_window(xid),
    send_input: (metadata) => {
      const view = state.views.get(metadata?.window)
      if (view === undefined) return { ok: false, errors: [`input rejected: no view for ${metadata?.window}`] }
      return view.session.send_input(metadata)
    },
    ...(options.input_forwarder_options ?? {}),
  })
}

const stop = async (state) => {
  if (state.stopped) return { ok: true }
  state.stopped = true
  await stop_mdns(state)
  if (typeof state.unsubscribe_source === 'function') state.unsubscribe_source()
  if (state.listener !== null) await state.listener.close()
  const sessions = [...state.all_sessions]
  await Promise.all(sessions.map(close_session_safe))
  if (state.input_forwarder !== null && typeof state.input_forwarder.close === 'function') {
    await Promise.resolve(state.input_forwarder.close()).catch(the_error)
  }
  if (typeof state.source.destroy === 'function') await Promise.resolve(state.source.destroy()).catch(the_error)
  if (typeof state.proxy.close === 'function') {
    for (const window of state.views.keys()) await Promise.resolve(state.proxy.close({ window })).catch(the_error)
  }
  if (state.proxy_backend !== null && typeof state.proxy_backend.destroy === 'function') {
    await Promise.resolve(state.proxy_backend.destroy()).catch(the_error)
  }
  if (typeof state.clipboard.close === 'function') await Promise.resolve(state.clipboard.close()).catch(the_error)
  state.outbound.clear()
  log_event(state, 'stop', {})
  emit(state, 'stop', {})
  return { ok: true }
}

const start = async (state) => {
  if (state.started) return { ok: true, address: state.address, host: state.listener?.host ?? null, port: state.listener?.port ?? null }
  if (state.stopped) return fail(['mesh manager is stopped'])
  if (state.options.listen === false) {
    state.started = true
    log_event(state, 'listening', { disabled: true })
    await start_mdns(state)
    return { ok: true, address: null, host: null, port: null }
  }
  const parsed = parse_host_port(state.config.listen)
  if (parsed === null) return new Error(`mesh: invalid listen address ${state.config.listen}`)
  const bind_host = state.config.bind_host ?? parsed.host
  const checked = validate_bind_host(bind_host)
  if (!checked.ok) return new Error(`mesh: ${checked.errors[0]}`)
  const port = Number.isInteger(state.options.port) ? state.options.port : parsed.port
  const listener = await create_listener({
    ops: state.options.ops,
    host: checked.host,
    port,
    backlog: state.options.backlog ?? 128,
    max_queue_bytes: state.max_queue_bytes,
    on_connection: (connection) => accept_connection(state, connection),
  })
  if (listener instanceof Error) return listener
  state.listener = listener
  state.address = listener.address
  state.started = true
  listener.on_error?.((error) => {
    log_event(state, 'listener_error', { error: error.message })
    emit(state, 'error', { transport: true, error: error.message })
  })
  log_event(state, 'listening', { address: listener.address })
  emit(state, 'listening', { address: listener.address })
  await start_mdns(state)
  return { ok: true, address: listener.address, host: listener.host, port: listener.port }
}

const reconnect_peer = async (state, name) => {
  const current = state.sessions.get(name)
  if (current !== undefined) {
    state.sessions.delete(name)
    await close_session_safe(current)
  }
  return ensure_peer(state, name)
}

const snapshot_views = (state) => [...state.views.values()].map((view) => ({ window: view.window, peer: view.peer }))

const source_for = (options, config, connection) => {
  if (options.source !== undefined) return options.source
  if (connection === null || connection === undefined) return create_source()
  const source = create_source({
    connection,
    host: config.id,
    display: config.displays[0] ?? ':1',
    include_override_redirect: config.share.include_override_redirect,
    ...(options.source_options ?? {}),
  })
  return source.x_error instanceof Error ? source.x_error : source
}

const proxy_for = (options, connection) => {
  if (options.proxy !== undefined) return options.proxy
  if (connection === null || connection === undefined) return create_proxy()
  const backend = create_x_proxy_backend({
    connection,
    depth: options.depth,
    transport: options.transport,
    id_start: options.proxy_id_start,
    ...(options.proxy_options ?? {}),
  })
  return backend instanceof Error ? backend : create_proxy({ backend })
}

const input_for = (options, config, connection) => {
  if (options.input !== undefined) return options.input
  if (connection === null || connection === undefined) return create_input()
  const injector = create_injector({
    connection,
    host: config.id,
    display: config.displays[0] ?? ':1',
    ...(options.inject_options ?? {}),
  })
  return injector instanceof Error ? injector : create_input({ adapter: injector })
}

const source_window_event = (state, event) => {
  if (event === null || typeof event !== 'object' || typeof event.window !== 'string') return
  const entry = state.shares.get(event.window)
  if (entry === undefined) return
  if (event.action === 'remove') {
    const meta = entry.meta
    state.shares.delete(event.window)
    for (const session of state.all_sessions) {
      if (session.phase !== 'ready') continue
      const allowed = entry.peers === null || entry.peers.has(session.peer.id)
      if (allowed || session.peer.subscriptions.has(event.window)) session.send_window_update('remove', meta)
    }
    return
  }
  const meta = event.meta
  if (meta === null || meta === undefined) return
  entry.meta = meta
  for (const session of state.all_sessions) {
    if (session.phase !== 'ready') continue
    if (entry.peers !== null && !entry.peers.has(session.peer.id)) continue
    session.send_window_update('update', meta)
  }
}

export const create_manager = (options = {}) => {
  const raw_config = options.config ?? { id: options.id ?? 'dominux', displays: options.displays ?? [':1'], listen: options.listen ?? '127.0.0.1:7444' }
  const checked = validate_config(raw_config)
  if (!checked.ok) return new Error(`mesh config: ${checked.errors.join('; ')}`)
  const config = checked.config
  const display = config.displays[0] ?? ':1'
  const source_connection = options.source_connection ?? options.connection ?? null
  const proxy_connection = options.proxy_connection ?? options.connection ?? null
  const inject_connection = options.inject_connection ?? options.connection ?? null
  const source = source_for(options, config, source_connection)
  const proxy = proxy_for(options, proxy_connection)
  const input = input_for(options, config, inject_connection)
  if (source instanceof Error) return source
  if (proxy instanceof Error) return proxy
  if (input instanceof Error) return input
  const state = {
    options,
    config,
    id: config.id,
    display,
    caps: Array.isArray(options.caps) ? [...options.caps] : [...CAPABILITIES],
    source,
    proxy,
    proxy_backend: proxy.backend ?? options.proxy_backend ?? null,
    input,
    input_forwarder: null,
    clipboard: null,
    shares: new Map(),
    sessions: new Map(),
    all_sessions: new Set(),
    views: new Map(),
    outbound: new Map(),
    seen_nonces: options.seen_nonces instanceof Set ? options.seen_nonces : new Set(options.seen_nonces ?? []),
    random: options.random,
    subtle: options.subtle,
    connect_timeout_ms: Number.isInteger(options.connect_timeout_ms) ? options.connect_timeout_ms : 5000,
    max_queue_bytes: Number.isInteger(options.max_queue_bytes) ? options.max_queue_bytes : undefined,
    listener: null,
    mdns: options.mdns !== undefined && options.mdns !== false && typeof options.mdns === 'object' ? options.mdns : null,
    mdns_enabled: options.mdns !== false && (config.mdns === true || (options.mdns !== undefined && options.mdns !== null)),
    mdns_error: null,
    mdns_port: Number.isInteger(options.mdns_port) ? options.mdns_port : null,
    address: null,
    started: false,
    stopped: false,
    started_at: Date.now(),
    events: [],
    emitter: create_emitter(),
  }
  state.clipboard = create_clipboard_for(state, options)
  state.input_forwarder = create_forwarder_for(state, options)
  state.shared_source = create_shared_source(state)
  state.unsubscribe_source = typeof state.source.on === 'function'
    ? state.source.on('window', (event) => source_window_event(state, event))
    : the_noop
  const operations = create_operations(state, {
    list_source,
    get_meta,
    share_allows: (window, peer_id) => share_allows(state, window, peer_id),
    ensure_peer: (name) => ensure_peer(state, name),
    log_event: (kind, fields) => log_event(state, kind, fields),
    emit: (event, value) => emit(state, event, value),
  })
  return {
    config,
    id: state.id,
    display: state.display,
    get source() { return state.source },
    get proxy() { return state.proxy },
    get input() { return state.input },
    get clipboard() { return state.clipboard },
    get input_forwarder() { return state.input_forwarder },
    get mdns() { return state.mdns },
    get listener() { return state.listener },
    get address() { return state.address },
    get started() { return state.started },
    get stopped() { return state.stopped },
    on: (event, handler) => state.emitter.on(event, handler),
    start: () => start(state),
    stop: () => stop(state),
    ensure_peer: (name) => ensure_peer(state, name),
    reconnect_peer: (name) => reconnect_peer(state, name),
    pump_input: (events) => (state.input_forwarder === null ? { ok: true, results: [] } : state.input_forwarder.pump(events)),
    share: operations.share,
    unshare: operations.unshare,
    open: operations.open,
    move: operations.move,
    list: operations.list,
    status: operations.status,
    log: (request = {}) => {
      const limit = Number.isInteger(request.limit) && request.limit > 0 ? Math.min(request.limit, MAX_EVENTS) : MAX_EVENTS
      return { events: state.events.slice(-limit) }
    },
    views: () => snapshot_views(state),
    session_for: (peer_id) => state.sessions.get(peer_id) ?? null,
  }
}
