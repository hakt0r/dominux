import { noop } from '../async.js'
import { CAPABILITIES } from './protocol.js'
import { validate_config } from './config.js'
import { create_source } from './source.js'
import { create_proxy } from './proxy.js'
import { create_x_proxy_backend } from './proxy-x.js'
import { create_operations } from './manager-ops.js'
import { create_input, create_input_forwarder } from './input.js'
import { create_injector } from './inject.js'
import { create_clipboard_service } from './clipboard-service.js'
import { create_clipboard_bridge } from './clipboard-bridge.js'
import { create_emitter } from './events.js'
import {
  create_shared_source,
  emit,
  get_meta,
  list_source,
  log_event,
  MAX_EVENTS,
  share_allows,
} from './manager-core.js'
import { ensure_peer, reconnect_peer } from './manager-connect.js'
import { start_manager, stop_manager } from './manager-lifecycle.js'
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
  if (
    connection === null || typeof connection.pump !== 'function' || backend === null ||
    typeof backend.remote_window !== 'function'
  ) {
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
const mdns_state = (options, config) => ({
  mdns: options.mdns !== undefined && options.mdns !== false && typeof options.mdns === 'object' ? options.mdns : null,
  mdns_enabled: options.mdns !== false &&
    (config.mdns === true || (options.mdns !== undefined && options.mdns !== null)),
  mdns_error: null,
  mdns_port: Number.isInteger(options.mdns_port) ? options.mdns_port : null,
})
const manager_state = (options, config, resources) => ({
  options,
  config,
  id: config.id,
  display: config.displays[0] ?? ':1',
  caps: Array.isArray(options.caps) ? [...options.caps] : [...CAPABILITIES],
  source: resources.source,
  proxy: resources.proxy,
  proxy_backend: resources.proxy.backend ?? options.proxy_backend ?? null,
  input: resources.input,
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
  ...mdns_state(options, config),
  address: null,
  started: false,
  stopped: false,
  started_at: Date.now(),
  events: [],
  emitter: create_emitter(),
})
const ACCESSOR_NAMES = Object.freeze([
  'source',
  'proxy',
  'input',
  'clipboard',
  'input_forwarder',
  'mdns',
  'listener',
  'address',
  'started',
  'stopped',
])
const attach_accessors = (api, state) => {
  for (const name of ACCESSOR_NAMES) {
    Object.defineProperty(api, name, { enumerable: true, get: () => state[name] })
  }
  return api
}
const log_events = (state, request = {}) => {
  const limit = Number.isInteger(request.limit) && request.limit > 0 ? Math.min(request.limit, MAX_EVENTS) : MAX_EVENTS
  return { events: state.events.slice(-limit) }
}
const manager_api = (state, operations) =>
  attach_accessors({
    config: state.config,
    id: state.id,
    display: state.display,
    on: (event, handler) => state.emitter.on(event, handler),
    start: () => start_manager(state),
    stop: () => stop_manager(state),
    ensure_peer: (name) => ensure_peer(state, name),
    reconnect_peer: (name) => reconnect_peer(state, name),
    pump_input: (
      events,
    ) => (state.input_forwarder === null ? { ok: true, results: [] } : state.input_forwarder.pump(events)),
    share: operations.share,
    unshare: operations.unshare,
    open: operations.open,
    move: operations.move,
    list: operations.list,
    status: operations.status,
    log: (request = {}) => log_events(state, request),
    views: () => snapshot_views(state),
    session_for: (peer_id) => state.sessions.get(peer_id) ?? null,
  }, state)
export const create_manager = (options = {}) => {
  const raw_config = options.config ??
    { id: options.id ?? 'dominux', displays: options.displays ?? [':1'], listen: options.listen ?? '127.0.0.1:7444' }
  const checked = validate_config(raw_config)
  if (!checked.ok) return new Error(`mesh config: ${checked.errors.join('; ')}`)
  const config = checked.config
  const source = source_for(options, config, options.source_connection ?? options.connection ?? null)
  const proxy = proxy_for(options, options.proxy_connection ?? options.connection ?? null)
  const input = input_for(options, config, options.inject_connection ?? options.connection ?? null)
  if (source instanceof Error) return source
  if (proxy instanceof Error) return proxy
  if (input instanceof Error) return input
  const state = manager_state(options, config, { source, proxy, input })
  state.clipboard = create_clipboard_for(state, options)
  state.input_forwarder = create_forwarder_for(state, options)
  state.shared_source = create_shared_source(state)
  state.unsubscribe_source = typeof state.source.on === 'function'
    ? state.source.on('window', (event) => source_window_event(state, event))
    : noop
  const operations = create_operations(state, {
    list_source,
    get_meta,
    share_allows: (window, peer_id) => share_allows(state, window, peer_id),
    ensure_peer: (name) => ensure_peer(state, name),
    log_event: (kind, fields) => log_event(state, kind, fields),
    emit: (event, value) => emit(state, event, value),
  })
  return manager_api(state, operations)
}
