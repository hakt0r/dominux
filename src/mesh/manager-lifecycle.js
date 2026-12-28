import { attempt, the_error } from '../async.js'
import { fail } from './result.js'
import { parse_host_port, validate_bind_host } from './config.js'
import { create_listener } from './transport.js'
import { create_mdns } from './mdns.js'
import { close_session_safe, emit, log_event } from './manager-core.js'
import { accept_connection } from './manager-connect.js'
const stop_mdns = async (state) => {
  if (state.mdns === null || state.mdns.closed === true) return
  state.mdns.closed = true
  await attempt(() => state.mdns.stop?.())
}
const mdns_error = (state, message) => {
  state.mdns_error = message
  log_event(state, 'mdns_error', { error: message })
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
      mdns_error(state, created.message)
      return
    }
    state.mdns = created
  }
  const started = await attempt(() => state.mdns.start?.())
  if (started instanceof Error || started?.ok === false) {
    const message = started instanceof Error ? started.message : started?.errors?.[0] ?? 'mdns failed to start'
    mdns_error(state, message)
    return
  }
  log_event(state, 'mdns', { service: state.mdns.service_type ?? state.config.id, port: state.mdns.port ?? null })
}
const close_resource = async (resource) => {
  if (resource !== null && resource !== undefined && typeof resource.close === 'function') {
    await Promise.resolve(resource.close()).catch(the_error)
  }
}
export const stop_manager = async (state) => {
  if (state.stopped) return { ok: true }
  state.stopped = true
  await stop_mdns(state)
  if (typeof state.unsubscribe_source === 'function') state.unsubscribe_source()
  if (state.listener !== null) await state.listener.close()
  await Promise.all([...state.all_sessions].map(close_session_safe))
  await close_resource(state.input_forwarder)
  if (typeof state.source.destroy === 'function') await Promise.resolve(state.source.destroy()).catch(the_error)
  if (typeof state.proxy.close === 'function') {
    for (const window of state.views.keys()) await Promise.resolve(state.proxy.close({ window })).catch(the_error)
  }
  await close_resource(state.proxy_backend)
  await close_resource(state.clipboard)
  state.outbound.clear()
  log_event(state, 'stop', {})
  emit(state, 'stop', {})
  return { ok: true }
}
const listener_error = (state) => (error) => {
  log_event(state, 'listener_error', { error: error.message })
  emit(state, 'error', { transport: true, error: error.message })
}
const listen_on = async (state, parsed) => {
  const bind_host = state.config.bind_host ?? parsed.host
  const checked = validate_bind_host(bind_host)
  if (!checked.ok) return new Error(`mesh: ${checked.errors[0]}`)
  const port = Number.isInteger(state.options.port) ? state.options.port : parsed.port
  return await create_listener({
    ops: state.options.ops,
    host: checked.host,
    port,
    backlog: state.options.backlog ?? 128,
    max_queue_bytes: state.max_queue_bytes,
    on_connection: (connection) => accept_connection(state, connection),
  })
}
export const start_manager = async (state) => {
  if (state.started) {
    return { ok: true, address: state.address, host: state.listener?.host ?? null, port: state.listener?.port ?? null }
  }
  if (state.stopped) return fail(['mesh manager is stopped'])
  if (state.options.listen === false) {
    state.started = true
    log_event(state, 'listening', { disabled: true })
    await start_mdns(state)
    return { ok: true, address: null, host: null, port: null }
  }
  const parsed = parse_host_port(state.config.listen)
  if (parsed === null) return new Error(`mesh: invalid listen address ${state.config.listen}`)
  const listener = await listen_on(state, parsed)
  if (listener instanceof Error) return listener
  state.listener = listener
  state.address = listener.address
  state.started = true
  listener.on_error?.(listener_error(state))
  log_event(state, 'listening', { address: listener.address })
  emit(state, 'listening', { address: listener.address })
  await start_mdns(state)
  return { ok: true, address: listener.address, host: listener.host, port: listener.port }
}
