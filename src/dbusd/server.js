import { build_message, resolve_max_length } from '../dbus/message.js'
import { create_activator } from './activator.js'
import { create_connection } from './connection.js'
import { DRIVER_NAME, ERROR_NAMES } from './errors.js'
import { close_fd_list, release_fd_batch, retain_fd_batch } from './fds.js'
import { drain_connections, flush_connections } from './io.js'
import { tick as run_tick } from './loop.js'
import { create_names } from './names.js'
import { create_pending_calls } from './pending.js'
import { create_policy } from './policy.js'
import { deliver, emit_driver_signal, send_driver_reply } from './route.js'
import { is_valid_guid, new_guid } from './guid.js'
import {
  DEFAULT_ACTIVATION_TIMEOUT_MS,
  DEFAULT_AUTH_TIMEOUT_MS,
  DEFAULT_MAX_CONNECTIONS,
  DEFAULT_MAX_MATCH_RULES,
  DEFAULT_MAX_PENDING_CALLS,
  DEFAULT_MAX_QUEUE_BYTES,
  DEFAULT_MAX_QUEUE_FDS,
  MAX_AUTH_LINE_BYTES,
  MAX_AUTH_LINES,
  MAX_UNIX_FDS,
} from './limits.js'
import { create_name_waiters } from './waiters.js'
import { attempt, noop } from '../async.js'
import { non_negative_int, positive_int } from './util.js'
const NO_REPLY_EXPECTED = 1
const NO_AUTO_START = 2
const READ_EVENTS = 1 | 8 | 16 | 0x2000
const WRITE_EVENTS = 4 | 8 | 16 | 0x2000
const DEFAULT_MACHINE_ID = '00000000000000000000000000000000'
const resolve_guid = (options) => {
  if (options.guid === undefined) return new_guid({ crypto: options.crypto })
  return is_valid_guid(options.guid) ? options.guid : new Error('dbusd: invalid bus guid')
}
const close_endpoint = (endpoint) => {
  if (typeof endpoint?.close !== 'function') return
  const result = endpoint.close()
  if (result !== null && result !== undefined && typeof result.catch === 'function') result.catch(noop)
}
const activation_env_map = (value) => {
  if (value instanceof Map) return new Map(value)
  if (value !== null && typeof value === 'object') return new Map(Object.entries(value))
  return new Map()
}
const failure = (message, dbusName) => Object.assign(new Error(message), { dbusName })
const start_service_failure = (error) =>
  failure(error?.message ?? 'activation failed', error?.dbusName ?? ERROR_NAMES.SpawnFailed)
export const create_server = (options = {}) => {
  const transport = options.transport
  if (
    transport === null || transport === undefined || typeof transport !== 'object' ||
    typeof transport.accept !== 'function'
  ) {
    return new Error('dbusd: server needs a transport with accept()')
  }
  const guid = resolve_guid(options)
  if (guid instanceof Error) return guid
  const allow_unix_fd = options.allow_unix_fd !== false
  const log = typeof options.log === 'function' ? options.log : noop
  const policy = options.policy ?? create_policy({ scope: options.scope, log })
  let wake_fn = noop
  const state = {
    transport,
    guid,
    policy,
    machine_id: typeof options.machine_id === 'string' && options.machine_id !== ''
      ? options.machine_id
      : DEFAULT_MACHINE_ID,
    features: Array.isArray(options.features)
      ? options.features
      : (allow_unix_fd ? ['HeaderFields', 'UnixFileDescriptorPassing'] : ['HeaderFields']),
    interfaces: Array.isArray(options.interfaces) ? options.interfaces : [],
    max_message_length: resolve_max_length(options.max_message_length ?? options.max_length),
    max_queue_bytes: positive_int(options.max_queue_bytes, DEFAULT_MAX_QUEUE_BYTES),
    max_queue_fds: positive_int(options.max_queue_fds, DEFAULT_MAX_QUEUE_FDS),
    max_connections: positive_int(options.max_connections, DEFAULT_MAX_CONNECTIONS),
    max_match_rules: positive_int(options.max_match_rules, DEFAULT_MAX_MATCH_RULES),
    max_unix_fds: allow_unix_fd ? non_negative_int(options.max_unix_fds, MAX_UNIX_FDS) : 0,
    max_pending_calls: positive_int(options.max_pending_calls, DEFAULT_MAX_PENDING_CALLS),
    activation_timeout_ms: positive_int(options.activation_timeout_ms, DEFAULT_ACTIVATION_TIMEOUT_MS),
    auth_timeout_ms: non_negative_int(options.auth_timeout_ms ?? options.timeout_ms, DEFAULT_AUTH_TIMEOUT_MS),
    max_line_bytes: positive_int(options.max_line_bytes, MAX_AUTH_LINE_BYTES),
    max_lines: positive_int(options.max_lines, MAX_AUTH_LINES),
    allow_anonymous: options.allow_anonymous === true,
    allow_unix_fd,
    now: typeof options.now === 'function' ? options.now : () => Date.now(),
    self_uid: Number.isInteger(options.self_uid) ? options.self_uid : null,
    self_pid: Number.isInteger(options.self_pid) ? options.self_pid : null,
    log,
    connections: new Map(),
    next_conn_id: 1,
    next_serial: 1,
    names: null,
    signals: null,
    waiters: null,
    pending_calls: null,
    activator: options.activator ?? null,
    activation_env: activation_env_map(options.activation_env),
    closed: false,
    stats: { accepted: 0, disconnected: 0, messages: 0, dropped: 0 },
  }
  const next_serial = () => {
    const value = state.next_serial
    state.next_serial = value >= 0xffffffff ? 1 : value + 1
    return value
  }
  const close_fd = (fd) => (typeof state.transport.close_fd === 'function' ? state.transport.close_fd(fd) : undefined)
  const send_driver = (conn, call, type, fields, signature, body) => {
    if (call.flags & NO_REPLY_EXPECTED) return
    const bytes = build_message({ type, serial: next_serial(), ...fields, signature, body })
    send_driver_reply(server, conn, bytes, { type, fields, signature, body })
  }
  const call_slot = (caller, message) => `${caller.unique_name}:${message.serial}`
  const track_call = (caller, target, message) => {
    if ((message.flags & NO_REPLY_EXPECTED) !== 0) return
    if (caller === null || caller.closed || target === null || target.closed) return
    const entry = { caller, target, message, serial: message.serial }
    target.pending_calls.set(call_slot(caller, message), entry)
    caller.outgoing_calls.add(entry)
  }
  const settle_call = (target, caller, serial) => {
    const key = `${caller.unique_name}:${serial}`
    const entry = target.pending_calls.get(key)
    if (entry === undefined) return
    target.pending_calls.delete(key)
    entry.caller.outgoing_calls.delete(entry)
  }
  const forget_caller = (caller) => {
    for (const entry of [...caller.outgoing_calls]) {
      entry.target.pending_calls.delete(call_slot(caller, entry.message))
      caller.outgoing_calls.delete(entry)
    }
  }
  const fail_target_calls = (target) => {
    const entries = [...target.pending_calls.values()]
    target.pending_calls.clear()
    for (const entry of entries) {
      entry.caller.outgoing_calls.delete(entry)
      if (entry.caller.closed || entry.caller.closing) continue
      server.error(
        entry.caller,
        entry.message,
        ERROR_NAMES.NoReply,
        'Message recipient disconnected from message bus without replying',
      )
    }
  }
  const server = {
    guid: state.guid,
    machine_id: state.machine_id,
    features: state.features,
    interfaces: state.interfaces,
    policy: state.policy,
    scope: state.policy.scope,
    max_message_length: state.max_message_length,
    max_queue_bytes: state.max_queue_bytes,
    max_queue_fds: state.max_queue_fds,
    max_connections: state.max_connections,
    max_match_rules: state.max_match_rules,
    max_unix_fds: state.max_unix_fds,
    self_uid: state.self_uid,
    self_pid: state.self_pid,
    connections: state.connections,
    stats: state.stats,
    log,
    close_fd,
    now: state.now,
    next_serial,
    get names() {
      return state.names
    },
    get signals() {
      return state.signals
    },
    get activator() {
      return state.activator
    },
    get activation_env() {
      return state.activation_env
    },
    get pending_calls() {
      return state.pending_calls
    },
    get closed() {
      return state.closed
    },
    reply: (conn, call, signature = '', body = []) => {
      send_driver(
        conn,
        call,
        'method_return',
        { sender: DRIVER_NAME, destination: conn.unique_name ?? undefined, replySerial: call.serial },
        signature,
        body,
      )
    },
    error: (conn, call, errorName, text = null) => {
      const detail = typeof text === 'string' ? text : null
      const fields = {
        sender: DRIVER_NAME,
        destination: conn.unique_name ?? undefined,
        replySerial: call.serial,
        errorName,
      }
      send_driver(conn, call, 'error', fields, detail === null ? '' : 's', detail === null ? [] : [detail])
    },
    admit_connection: null,
    accept_connections: null,
    disconnect: null,
    defer_close: null,
    drain_connections: (ready) => drain_connections(server, ready),
    track_call,
    settle_call,
    poll_fds: () => {
      const fds = [], listener = state.transport?.fd
      if (!state.closed && Number.isInteger(listener) && listener >= 0) fds.push(listener)
      for (const conn of state.connections.values()) {
        const fd = conn.transport?.fd
        if (!conn.closed && Number.isInteger(fd) && fd >= 0) fds.push(fd)
      }
      return fds
    },
    poll_wait_entries: () => {
      const entries = [], listener = state.transport?.fd
      if (!state.closed && Number.isInteger(listener) && listener >= 0) {
        entries.push({ fd: listener, events: READ_EVENTS })
      }
      for (const conn of state.connections.values()) {
        const fd = conn.transport?.fd
        if (conn.closed || !Number.isInteger(fd) || fd < 0) continue
        entries.push({ fd, events: READ_EVENTS | (conn.pending_bytes > 0 ? WRITE_EVENTS : 0) })
      }
      return entries
    },
    flush_connections: (ready = null) => flush_connections(server, ready),
    set_wake: (fn) => {
      wake_fn = typeof fn === 'function' ? fn : noop
    },
    wake: () => wake_fn(),
    next_deadline: () => {
      if (state.closed) return Infinity
      let next = Infinity
      for (const conn of state.connections.values()) {
        if (conn.closed || conn.closing || conn.authenticated) continue
        if (conn.auth_deadline < next) next = conn.auth_deadline
      }
      return next
    },
    wait_activity: (timeout, signal) =>
      typeof state.transport?.wait_activity === 'function'
        ? state.transport.wait_activity(timeout, signal)
        : null,
    wait_for_name: (name, timeout_ms) => state.waiters.wait(name, timeout_ms),
    flush_pending_calls: (name) => state.pending_calls.flush(name),
    activator_names:
      () => (state.activator === null || typeof state.activator.names !== 'function' ? [] : state.activator.names()),
    activator_has: (name) =>
      state.activator !== null && typeof state.activator.has === 'function' && state.activator.has(name),
    start_service: (name) => {
      if (state.activator === null || typeof state.activator.start !== 'function') {
        return Promise.resolve(
          failure(`The name ${name} was not provided by any .service files`, ERROR_NAMES.ServiceUnknown),
        )
      }
      return Promise.resolve().then(() => state.activator.start(name)).catch(start_service_failure)
    },
    update_activation_environment: (entries) => {
      for (const [key, value] of entries) {
        if (typeof key === 'string' && value !== undefined && value !== null) {
          state.activation_env.set(key, String(value))
        }
      }
    },
    reload_config: async () => {
      const before = server.activator_names().join(',')
      const policy_error = await state.policy.reload()
      if (policy_error instanceof Error) {
        state.log('policy reload rejected; keeping previous policy', { error: policy_error.message })
      }
      if (state.activator !== null && typeof state.activator.reload === 'function') await state.activator.reload()
      if (server.activator_names().join(',') !== before) {
        emit_driver_signal(server, 'ActivatableServicesChanged', '', [])
      }
      return null
    },
    tick: () => run_tick(server),
    close: async () => {
      if (state.closed) return
      state.closed = true
      state.pending_calls.close()
      state.waiters.close()
      for (const conn of [...state.connections.values()]) {
        conn.closing = true
        conn.close()
      }
      state.connections.clear()
      if (typeof state.transport.close === 'function') await attempt(() => state.transport.close())
    },
  }
  const release_entry_batch = (entry) => {
    if (entry.batch === null || entry.batch === undefined) return
    const batch = entry.batch
    entry.batch = null
    release_fd_batch(batch)
  }
  const on_pending_flush = (entry, name) => {
    const target = state.names.resolve_connection(name)
    try {
      if (target === null || target.monitor) {
        server.error(
          entry.conn,
          entry.message,
          ERROR_NAMES.ServiceUnknown,
          `The name ${name} was not provided by any .service files`,
        )
        return
      }
      if (!state.policy.allow_receive(target, entry.message)) {
        server.error(entry.conn, entry.message, ERROR_NAMES.AccessDenied, `Rejected receive by ${name}`)
        return
      }
      track_call(entry.conn, target, entry.message)
      deliver(server, target, entry.wire, entry.batch)
    } finally {
      release_entry_batch(entry)
    }
  }
  const on_pending_fail = (entry, name, errorName, text) => {
    try {
      server.error(entry.conn, entry.message, errorName, text)
    } finally {
      release_entry_batch(entry)
    }
  }
  server.queue_activation_call = (destination, conn, wire, message, batch) => {
    if ((message.flags & NO_AUTO_START) !== 0) return 'unknown'
    if (state.activator === null || typeof state.activator.start !== 'function' || !server.activator_has(destination)) {
      return 'unknown'
    }
    const owned_batch = batch === null ? null : retain_fd_batch(batch)
    if (!state.pending_calls.enqueue(destination, { conn, wire, message, batch: owned_batch })) {
      if (owned_batch !== null) release_fd_batch(owned_batch)
      return 'limits'
    }
    Promise.resolve(state.activator.start(destination)).then((result) => {
      if (result instanceof Error) {
        state.pending_calls.fail(destination, result.dbusName ?? ERROR_NAMES.SpawnFailed, result.message)
        return
      }
      state.pending_calls.flush(destination)
    }, (error) => {
      state.pending_calls.fail(destination, ERROR_NAMES.SpawnFailed, error?.message ?? 'activation failed')
    })
    return 'queued'
  }
  const admit = async (endpoint) => {
    if (endpoint === null || endpoint === undefined) return new Error('dbusd: no connection transport')
    if (endpoint instanceof Error) return endpoint
    const peer = typeof endpoint.peer_cred === 'function' ? await attempt(() => endpoint.peer_cred()) : null
    const id = state.next_conn_id
    state.next_conn_id += 1
    const conn = create_connection({
      id,
      transport: endpoint,
      peer,
      guid: state.guid,
      allow_anonymous: state.allow_anonymous,
      allow_unix_fd: state.allow_unix_fd,
      timeout_ms: state.auth_timeout_ms,
      max_line_bytes: state.max_line_bytes,
      max_lines: state.max_lines,
      max_length: state.max_message_length,
      max_queue_bytes: state.max_queue_bytes,
      max_queue_fds: state.max_queue_fds,
      max_match_rules: state.max_match_rules,
      now: state.now,
      on_enqueue: () => wake_fn(),
    })
    if (conn instanceof Error) {
      close_endpoint(endpoint)
      return conn
    }
    state.connections.set(conn.id, conn)
    return conn
  }
  const accept_connections = async (ready_fds = null) => {
    if (state.closed) return 0
    const listener = state.transport?.fd
    if (ready_fds !== null && Number.isInteger(listener)) {
      if (!ready_fds.has(listener)) return 0
    } else if (typeof state.transport.poll === 'function') {
      const ready = await attempt(() => state.transport.poll())
      if (ready instanceof Error || !ready) return 0
    }
    let accepted = 0
    while (state.connections.size < state.max_connections) {
      const endpoint = await attempt(() => state.transport.accept())
      if (endpoint instanceof Error) return accepted
      if (endpoint === null || endpoint === undefined) break
      const conn = await admit(endpoint)
      if (conn instanceof Error) continue
      state.stats.accepted += 1
      accepted += 1
    }
    return accepted
  }
  const disconnect = (conn, reason) => {
    if (conn.closed) return
    fail_target_calls(conn)
    forget_caller(conn)
    if (!conn.closing) conn.closing = true
    conn.close_reason = conn.close_reason ?? reason
    if (Array.isArray(conn.received_fds) && conn.received_fds.length > 0) {
      close_fd_list(conn.received_fds, close_fd)
      conn.received_fds = []
    }
    state.names.release_connection(conn)
    conn.close()
    state.connections.delete(conn.id)
    state.stats.disconnected += 1
  }
  const defer_close = (conn, reason) => {
    if (conn.closed) return
    if (conn.hello_done) return disconnect(conn, reason)
    conn.closing = true
    conn.close_reason = conn.close_reason ?? reason
  }
  server.admit_connection = admit
  server.accept_connections = accept_connections
  server.disconnect = disconnect
  server.defer_close = defer_close
  state.signals = {
    owner_changed: (name, old_owner, new_owner) => {
      const count = emit_driver_signal(server, 'NameOwnerChanged', 'sss', [name, old_owner, new_owner])
      if (new_owner !== '' && state.waiters !== null) state.waiters.notify(name)
      return count
    },
    acquired: (conn, name) => emit_driver_signal(server, 'NameAcquired', 's', [name], conn),
    lost: (
      conn,
      name,
    ) => (conn.monitor || conn.entering_monitor ? 0 : emit_driver_signal(server, 'NameLost', 's', [name], conn)),
  }
  state.names = create_names({ signals: state.signals })
  state.waiters = create_name_waiters({ has_owner: (name) => state.names.has_owner(name) })
  state.pending_calls = create_pending_calls({
    timeout_ms: state.activation_timeout_ms,
    max_entries: state.max_pending_calls,
    on_flush: on_pending_flush,
    on_fail: on_pending_fail,
  })
  if (options.activator === undefined) {
    const activation_options = options.activation ?? null
    const registry = options.service_registry ?? activation_options?.registry ?? null
    if (registry !== null || activation_options !== null) {
      state.activator = create_activator({
        scope: options.scope ?? state.policy.scope,
        runtime: activation_options?.runtime ?? '',
        socket_path: activation_options?.socket_path ?? '',
        control_socket: activation_options?.control_socket,
        backend: activation_options?.backend,
        allow_exec: activation_options?.allow_exec,
        timeout_ms: state.activation_timeout_ms,
        registry,
        activation_env: () => state.activation_env,
        has_owner: (name) => state.names.has_owner(name),
        wait_for_name: (name, timeout_ms) => state.waiters.wait(name, timeout_ms),
        spawn: activation_options?.spawn,
        spawn_options: activation_options?.spawn_options,
        connect_control: activation_options?.connect_control,
        clock: activation_options?.clock,
        log,
      })
    }
  }
  return server
}
