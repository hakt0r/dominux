// loop — bounded per-tick accept/read/pump/flush and connection cleanup.

import {
  PROTOCOL_VERSION,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_CLIENT,
  SUBSCRIPTION_EVENT_NEW,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SINK_INPUT,
  SUBSCRIPTION_EVENT_SOURCE_OUTPUT,
} from '../pulse/constants.js'
import { create_session } from '../pulse/session.js'
import { dispatch_request } from '../pulse/dispatch.js'
import { is_shm_frame, register_memfd_payload, shm_info_from_frame } from '../pulse/shm.js'
import { emit_facility } from './events.js'
import { pump_streams } from './pump.js'
import { control_socket_tick, stop_control_socket } from './control_socket.js'
import { sync_engine_state } from './devices.js'
import { create_pw_session } from '../pw/session.js'
import { disconnect as disconnect_pw_session, tick as tick_pw_server } from '../pw/server.js'
import {
  add_client,
  remove_client,
  remove_sink_input,
  remove_source_output,
  update_client_name,
} from './state.js'

const the_error = (error) => error
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const make_context = (service, session) => ({
  service,
  state: service.state,
  engine: service.engine,
  config: service.config,
  session,
  client: session.client,
  now_ms: service.now(),
})

const handle_ready = async (service, session) => {
  const client = session.client
  const updated = update_client_name(client, {
    proplist: session.handshake.proplist,
    application_name: session.handshake.application_name,
  })
  if (updated instanceof Error) return updated
  emit_facility(service.state, SUBSCRIPTION_EVENT_CLIENT, SUBSCRIPTION_EVENT_CHANGE, client.index)
  if (!session.memfd || session.shm_registered !== null) return null
  if (service.shm_enabled === false || typeof service.engine.create_shm !== 'function') return null
  const shm = await Promise.resolve()
    .then(() => service.engine.create_shm(service.shm_size))
    .catch(the_error)
  if (shm instanceof Error || shm === null || shm === undefined || !Number.isInteger(shm.shm_id)) {
    service.log('memfd registration unavailable; using socket memblock fallback')
    return null
  }
  const payload = register_memfd_payload(shm.shm_id)
  if (payload instanceof Error) return payload
  const failure = session.queue_payload(payload, { fds: [shm.fd] })
  if (failure instanceof Error) return failure
  session.shm_registered = { shm_id: shm.shm_id, fd: shm.fd, size: shm.size }
  return null
}

const sink_input_by_channel = (state, client_index, channel) => {
  for (const record of state.sink_inputs.values()) {
    if (record.client === client_index && record.channel === channel) return record
  }
  return null
}

const consume_request_credit = (stream, bytes) => {
  if (!Number.isFinite(bytes) || bytes <= 0) return
  if (!Number.isFinite(stream.request_credit)) return
  stream.request_credit = Math.max(0, stream.request_credit - bytes)
}

const read_registered_shm = async (service, registration, info) => {
  const shim = service.transport?.shim ?? null
  const fd = registration.fds?.[0]
  if (shim === null || typeof shim !== 'object' || !Number.isInteger(fd) || fd < 0) return null
  if (typeof shim.fd_size !== 'function' || typeof shim.mmap !== 'function' ||
    typeof shim.ptr_offset !== 'function' || typeof shim.read_bytes !== 'function' ||
    typeof shim.munmap !== 'function') return null
  const size = await Promise.resolve().then(() => shim.fd_size(fd)).catch(the_error)
  if (size instanceof Error || !Number.isInteger(size) || size <= 0) return null
  if (info.index < 0 || info.length <= 0 || info.index + info.length > size) return null
  const pointer = await Promise.resolve().then(() => shim.mmap(size, 3, 1, fd, 0)).catch(the_error)
  if (pointer instanceof Error || pointer === null || pointer === undefined) return null
  const at = await Promise.resolve().then(() => shim.ptr_offset(pointer, info.index)).catch(the_error)
  const bytes = at instanceof Error
    ? at
    : await Promise.resolve().then(() => shim.read_bytes(at, info.length)).catch(the_error)
  await Promise.resolve().then(() => shim.munmap(pointer, size)).catch(the_error)
  return bytes instanceof Error ? null : bytes
}

const push_bytes = async (service, stream, bytes) => {
  const result = await Promise.resolve()
    .then(() => service.engine.stream_push(stream.engine_id, bytes))
    .catch(the_error)
  if (result instanceof Error) return
  consume_request_credit(stream, bytes.length)
  stream.write_index = (stream.write_index ?? 0) + (result.accepted ?? bytes.length)
  if (result.overflow === true) stream.overflow_pending = true
}

const stream_push = async (service, session, stream, frame) => {
  const engine = service.engine
  if (is_shm_frame(frame)) {
    const info = shm_info_from_frame(frame)
    if (info instanceof Error) return null
    if (info.length % stream.frame_size !== 0) return null
    const registration = session?.client_shm?.get(info.shm_id) ?? null
    if (registration !== null) {
      const bytes = await read_registered_shm(service, registration, info)
      if (bytes instanceof Uint8Array && bytes.length > 0) await push_bytes(service, stream, bytes)
      return null
    }
    if (typeof engine.stream_push_shm !== 'function') return null
    const result = await Promise.resolve()
      .then(() => engine.stream_push_shm(stream.engine_id, info))
      .catch(the_error)
    if (result instanceof Error) return null
    consume_request_credit(stream, info.length)
    stream.write_index = (stream.write_index ?? 0) + (result.accepted ?? 0)
    if (result.overflow === true) stream.overflow_pending = true
    return null
  }
  const bytes = frame.payload
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null
  if (bytes.length % stream.frame_size !== 0) return null
  await push_bytes(service, stream, bytes)
  return null
}

const handle_memblock = async (service, session, frame) => {
  const client = session.client
  if (client === null || client === undefined) return null
  const stream = sink_input_by_channel(service.state, client.index, frame.channel)
  if (stream === null) return null
  if (stream.frame_size === undefined || stream.frame_size <= 0) return null
  return stream_push(service, session, stream, frame)
}

const add_connection = (service, listener, conn) => {
  const client = add_client(service.state, {
    session: null,
    peer_uid: conn?.peer_uid ?? null,
  })
  const handshake = {
    cookie: service.auth_cookie,
    server_version: PROTOCOL_VERSION,
    server_uid: service.uid,
    peer_uid: client.peer_uid,
    anonymous: service.anonymous,
    shm: service.shm_enabled,
    memfd: service.memfd_enabled,
    client_index: client.index,
    server_cookie: service.state.server.cookie,
  }
  const session = create_session({
    handshake,
    client,
    max_outbox: service.limits.max_outbox,
    dispatch: (session, payload) => dispatch_request(make_context(service, session), payload),
    on_ready: (session) => handle_ready(service, session),
    on_memblock: (session, frame) => handle_memblock(service, session, frame),
    on_shm: () => null,
  })
  if (session instanceof Error) {
    remove_client(service.state, client.index)
    service.transport.close(conn)
    service.log(`connection setup failed: ${session.message}`)
    return null
  }
  client.session = session
  emit_facility(service.state, SUBSCRIPTION_EVENT_CLIENT, SUBSCRIPTION_EVENT_NEW, client.index)
  const record = {
    id: service.next_connection,
    conn,
    listener,
    kind: 'pulse',
    peer_uid: client.peer_uid,
    client_index: client.index,
    session,
  }
  service.next_connection += 1
  service.connections.push(record)
  return record
}

const add_pw_connection = (service, listener, conn) => {
  if (service.pw === null || service.pw === undefined) {
    Promise.resolve().then(() => service.transport.close(conn)).catch(the_error)
    return null
  }
  const session = create_pw_session(service.pw, {
    conn,
    peer_uid: conn?.peer_uid ?? null,
    uid: service.uid,
    max_outbox: service.limits.max_outbox,
  })
  const record = {
    id: service.next_connection,
    conn,
    listener,
    kind: 'pipewire',
    peer_uid: conn?.peer_uid ?? null,
    session,
  }
  service.next_connection += 1
  service.connections.push(record)
  return record
}

const accept_connections = async (service, counts) => {
  let accepted = 0
  for (const listener of service.listeners) {
    while (accepted < service.limits.accept_per_tick) {
      const outcome = await Promise.resolve()
        .then(() => service.transport.accept(listener.id))
        .catch(the_error)
      if (outcome instanceof Error) {
        service.log(`accept failed on ${listener.name}: ${outcome.message}`)
        break
      }
      if (outcome === null || outcome === undefined) break
      accepted += 1
      counts.accepted += 1
      if (service.connections.length >= service.limits.max_clients) {
        service.log('connection limit reached; rejecting client')
        await Promise.resolve().then(() => service.transport.close(outcome)).catch(the_error)
        continue
      }
      if (listener.kind === 'pipewire') {
        add_pw_connection(service, listener, outcome)
        continue
      }
      add_connection(service, listener, outcome)
    }
    if (accepted >= service.limits.accept_per_tick) break
  }
}

const read_connections = async (service, counts) => {
  let budget = service.limits.read_budget
  for (const record of service.connections) {
    const session = record.session
    if (session === null || session.closed || session.overflowed || session.closing) continue
    for (let index = 0; index < service.limits.reads_per_client && budget > 0; index += 1) {
      const outcome = await Promise.resolve()
        .then(() => service.transport.read(record.conn, Math.min(service.limits.read_chunk, budget)))
        .catch(the_error)
      if (outcome instanceof Error) {
        session.close_now(outcome)
        break
      }
      if (outcome === null || outcome === undefined) break
      if (outcome.eof === true) {
        session.close_now(new Error('audio: peer closed connection'))
        break
      }
      const bytes = outcome.bytes instanceof Uint8Array ? outcome.bytes : new Uint8Array(0)
      if (bytes.length === 0) break
      budget -= bytes.length
      counts.read_bytes += bytes.length
      const fed = await session.feed(bytes, outcome.fds ?? [])
      if (!fed.ok) break
      counts.frames += fed.frames ?? 0
      if (session.closed || session.closing || session.overflowed) break
    }
    if (budget <= 0) break
  }
}

const flush_connections = async (service, counts) => {
  for (const record of service.connections) {
    const session = record.session
    if (session === null || session.overflowed) continue
    if (session.pending_bytes() === 0 && !session.closed && !session.closing) continue
    const written = await session.flush(service.transport, record.conn, service.limits.write_chunk)
    if (written instanceof Error) {
      session.close_now(written)
      continue
    }
    counts.written += written
  }
}

const release_session_shm = async (service, session) => {
  if (session === null || session.shm_registered === null || session.shm_registered === undefined) return
  const shm_id = session.shm_registered.shm_id
  session.shm_registered = null
  if (typeof service.engine.release_shm === 'function') {
    await Promise.resolve().then(() => service.engine.release_shm(shm_id)).catch(the_error)
  }
}

const release_client_shm = async (service, session) => {
  if (session === null || session === undefined || session.client_shm === undefined) return
  const shim = service.transport?.shim ?? null
  const close_fd = shim !== null && typeof shim === 'object' && typeof shim.close === 'function'
  for (const registration of session.client_shm.values()) {
    if (!close_fd) continue
    for (const fd of registration.fds ?? []) {
      if (Number.isInteger(fd) && fd >= 0) {
        await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
      }
    }
  }
  session.client_shm.clear()
}

const cleanup_connection = async (service, record, reason = null) => {
  const index = service.connections.indexOf(record)
  if (index < 0) return
  service.connections.splice(index, 1)
  const session = record.session
  if (record.kind === 'pipewire') {
    if (session !== null && !session.closed) session.close_now(reason ?? new Error('audio: connection closed'))
    if (service.pw !== null && service.pw !== undefined && session !== null) {
      await Promise.resolve().then(() => disconnect_pw_session(service.pw, session)).catch(the_error)
    }
    await Promise.resolve().then(() => service.transport.close(record.conn)).catch(the_error)
    return
  }
  await release_session_shm(service, session)
  await release_client_shm(service, session)
  if (session !== null && !session.closed) session.close_now(reason ?? new Error('audio: connection closed'))
  const client = service.state.clients.get(record.client_index) ?? null
  if (client !== null) {
    for (const stream of [...service.state.sink_inputs.values()]) {
      if (stream.client !== client.index) continue
      await Promise.resolve().then(() => service.engine.stream_destroy(stream.engine_id)).catch(the_error)
      remove_sink_input(service.state, stream.index)
      emit_facility(service.state, SUBSCRIPTION_EVENT_SINK_INPUT, SUBSCRIPTION_EVENT_REMOVE, stream.index)
    }
    for (const stream of [...service.state.source_outputs.values()]) {
      if (stream.client !== client.index) continue
      await Promise.resolve().then(() => service.engine.stream_destroy(stream.engine_id)).catch(the_error)
      remove_source_output(service.state, stream.index)
      emit_facility(service.state, SUBSCRIPTION_EVENT_SOURCE_OUTPUT, SUBSCRIPTION_EVENT_REMOVE, stream.index)
    }
    remove_client(service.state, client.index)
    emit_facility(service.state, SUBSCRIPTION_EVENT_CLIENT, SUBSCRIPTION_EVENT_REMOVE, client.index)
  }
  await Promise.resolve().then(() => service.transport.close(record.conn)).catch(the_error)
}

const reap_connections = async (service, counts) => {
  for (const record of [...service.connections]) {
    const session = record.session
    if (session === null) {
      await cleanup_connection(service, record)
      counts.closed += 1
      continue
    }
    const draining_close = (session.closed || session.closing) && session.pending_bytes() === 0
    if (!session.overflowed && !draining_close) continue
    await cleanup_connection(service, record, session.close_reason)
    counts.closed += 1
  }
}

const drain_engine_events = async (service) => {
  const engine = service.engine
  let list = []
  if (typeof engine.events === 'function') {
    const value = await Promise.resolve().then(() => engine.events()).catch(the_error)
    if (Array.isArray(value)) list = value
  } else if (typeof engine.dispatch === 'function') {
    await Promise.resolve().then(() => engine.dispatch(0)).catch(the_error)
  }
  if (list.length === 0) return false
  let refresh = false
  for (const event of list) {
    if (event.kind === 4) service.state.stats.xruns += 1
    if (event.kind >= 5 && event.kind <= 8) refresh = true
  }
  if (refresh) await sync_engine_state(service)
  return refresh
}

const tick_hotplug = async (service) => {
  const hotplug = service.hotplug
  if (hotplug === null || hotplug === undefined || typeof hotplug.poll !== 'function') return
  await Promise.resolve().then(() => hotplug.poll(service, service.now())).catch(the_error)
}

const tick_pipewire = async (service, counts) => {
  if (service.pw === null || service.pw === undefined) return
  await Promise.resolve().then(() => tick_pw_server(service.pw, counts)).catch(the_error)
}

export const tick = async (service) => {
  if (service.stopped) {
    return { accepted: 0, read_bytes: 0, frames: 0, written: 0, closed: 0, active: false }
  }
  const counts = { accepted: 0, read_bytes: 0, frames: 0, written: 0, closed: 0 }
  await accept_connections(service, counts)
  await read_connections(service, counts)
  await control_socket_tick(service, counts)
  await drain_engine_events(service)
  await pump_streams(service, counts)
  await tick_hotplug(service)
  if (typeof service.suspend_idle === 'function') await service.suspend_idle(service.now())
  await tick_pipewire(service, counts)
  await flush_connections(service, counts)
  await reap_connections(service, counts)
  counts.active = counts.accepted > 0 || counts.read_bytes > 0 || counts.frames > 0 ||
    counts.written > 0 || counts.closed > 0
  return counts
}

const wait_tick = async (service, signal) => {
  if (signal?.aborted === true || service.stopped) return
  const poll = typeof service.transport.poll === 'function'
    ? Promise.resolve().then(() => service.transport.poll(service.poll_ms)).catch(the_error)
    : delay(service.poll_ms)
  if (signal === null || signal === undefined || typeof signal.addEventListener !== 'function') {
    await poll
    return
  }
  const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
  await Promise.race([poll, aborted])
}

export const stop_service = async (service) => {
  if (service.stopped) return
  service.stopped = true
  await stop_control_socket(service)
  for (const listener of service.listeners) {
    const close = service.transport.close_listener
    if (typeof close !== 'function') continue
    await Promise.resolve().then(() => close(listener.id)).catch(the_error)
  }
  for (const record of [...service.connections]) {
    await cleanup_connection(service, record, new Error('audio: service stopped'))
  }
  if (service.bt_audio !== undefined && service.bt_audio !== null && typeof service.bt_audio.stop === 'function') {
    await Promise.resolve().then(() => service.bt_audio.stop()).catch(the_error)
  }
  if (typeof service.engine.stop === 'function') {
    await Promise.resolve().then(() => service.engine.stop()).catch(the_error)
  }
}

export const run_loop = async (service, signal) => {
  while (!service.stopped && signal?.aborted !== true) {
    const counts = await tick(service)
    if (counts.active === false) await wait_tick(service, signal)
    await delay(0)
  }
  await stop_service(service)
}

export { cleanup_connection }
