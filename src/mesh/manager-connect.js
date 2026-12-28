import { noop, the_error } from '../async.js'
import { decode_token, parse_host_port } from './config.js'
import { connect_to } from './transport.js'
import { create_session } from './session.js'
import {
  cleanup_session,
  close_session_safe,
  emit,
  log_event,
  peer_policy,
  resolve_peer_token,
  sync_proxies,
  window_of_event,
} from './manager-core.js'
const wait_ready = (session, timeout_ms) => {
  if (session.phase === 'ready') return Promise.resolve(session)
  if (session.phase === 'failed' || session.closed) {
    return Promise.resolve(new Error(session.last_error ?? 'mesh session failed'))
  }
  return new Promise((resolve) => {
    let timer = null
    let off_ready = noop
    let off_close = noop
    let off_error = noop
    const finish = (value) => {
      if (timer !== null) clearTimeout(timer)
      off_ready()
      off_close()
      off_error()
      resolve(value)
    }
    timer = setTimeout(
      () => finish(new Error(`mesh: handshake with ${session.peer.id || 'peer'} timed out`)),
      timeout_ms,
    )
    off_ready = session.on('ready', () => finish(session))
    off_close = session.on(
      'close',
      (info) =>
        finish(new Error(session.last_error ?? `mesh: connection closed (${info?.reason ?? 'closed'}) before ready`)),
    )
    off_error = session.on('error', (info) => {
      if (session.phase !== 'failed') return
      finish(new Error(session.last_error ?? info?.errors?.[0] ?? 'mesh session failed'))
    })
  })
}
const on_ready = (state, session) => (info) => {
  state.sessions.set(info.peer, session)
  log_event(state, 'ready', { peer: info.peer, role: info.role, caps: info.caps })
  emit(state, 'peer_ready', info)
}
const on_window_list = (state, session) => (info) => {
  emit(state, 'window_list', info)
  sync_proxies(state, session)
}
const on_window = (state, session) => (info) => {
  emit(state, 'window', info)
  if (info?.action !== 'remove') {
    sync_proxies(state, session)
    return
  }
  const window = window_of_event(info)
  const view = window === null ? undefined : state.views.get(window)
  if (view === undefined || view.session !== session) return
  state.views.delete(window)
  Promise.resolve(state.proxy.close({ window })).catch(the_error)
  emit(state, 'close_view', { window, peer: view.peer })
}
const on_error = (state) => (info) => {
  log_event(state, 'error', { peer: info?.peer ?? null, errors: info?.errors ?? [info?.message ?? 'error'] })
  emit(state, 'error', info)
}
const attach_session = (state, session) => {
  state.all_sessions.add(session)
  session.on('ready', on_ready(state, session))
  session.on('window_list', on_window_list(state, session))
  session.on('window', on_window(state, session))
  session.on('input', (info) => emit(state, 'input', info))
  session.on('clipboard', (info) => emit(state, 'clipboard', info))
  session.on('error', on_error(state))
  session.on('close', (info) => cleanup_session(state, session, info))
  return session
}
const peer_session = (state, session_options) =>
  create_session({
    id: state.id,
    display: state.display,
    caps: state.caps,
    source: state.shared_source,
    proxy: state.proxy,
    input: state.input,
    clipboard: state.clipboard,
    random: state.random,
    subtle: state.subtle,
    seen_nonces: state.seen_nonces,
    ...session_options,
  })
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
  const session = peer_session(state, {
    role: 'client',
    connection,
    token: token.bytes,
    expected_peer_id: name,
    policy_for: () => peer_policy(state, name),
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
export const ensure_peer = (state, name) => {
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
export const accept_connection = (state, connection) => {
  if (state.stopped) {
    connection.close({ drain: false }).catch(noop)
    return
  }
  const session = peer_session(state, {
    role: 'server',
    connection,
    resolve_token: (peer_id) => resolve_peer_token(state, peer_id),
    policy_for: (peer_id) => peer_policy(state, peer_id),
  })
  if (session instanceof Error) {
    connection.close({ drain: false }).catch(noop)
    log_event(state, 'error', { errors: [session.message] })
    return
  }
  attach_session(state, session)
  log_event(state, 'accepted', { remote: connection.remote })
  session.start()
}
export const reconnect_peer = async (state, name) => {
  const current = state.sessions.get(name)
  if (current !== undefined) {
    state.sessions.delete(name)
    await close_session_safe(current)
  }
  return ensure_peer(state, name)
}
