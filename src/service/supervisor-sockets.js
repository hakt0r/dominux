import * as activation from './activation.js'
import * as notify from './notify.js'
import { notify_socket_path } from './settings.js'
import { attempt, noop, the_error } from '../async.js'
const external_binary = (entry) => entry.unit?.mode === 'system' || entry.unit?.mode === 'bundle'
export const prepare_service_listeners = async (entry, roots, options = {}) => {
  const sockets = entry.definition.sockets ?? []
  if (external_binary(entry) || sockets.length === 0 || options.bind_sockets === false) {
    return { ok: true, external: false, listeners: [] }
  }
  const create = options.create_listener ?? options.bind_listener ?? options.bind_socket ?? activation.create_listener,
    listeners = []
  const release = () => activation.release_listeners(listeners, options)
  for (const socket of sockets) {
    const result = await attempt(() => create(socket, roots, options.listener_options ?? options))
    if (result instanceof Error) {
      await release()
      return { ok: false, code: 'socket-error', message: result.message }
    }
    if (result.ok !== true) {
      await release()
      return { ok: false, code: result.code ?? 'socket-error', message: result.message ?? 'socket bind failed' }
    }
    if (result.state === 'external') {
      await release()
      return { ok: true, external: true, listeners: [], path: result.path }
    }
    listeners.push(result.listener)
  }
  return { ok: true, external: false, listeners }
}
export const prepare_service_notify = async (entry, roots, options = {}) => {
  const definition = entry.definition, needs = definition.ready === 'notify' || Number(definition.watchdogSec ?? 0) > 0
  if (!needs || options.bind_notify === false) return { ok: true, socket: null }
  if (entry.notify_socket !== null) return { ok: true, socket: entry.notify_socket }
  const bind = options.bind_notify_socket ?? notify.bind_notify_socket, path = notify_socket_path(definition, roots)
  const socket = await attempt(() =>
    bind({ name: entry.name, path, mode: notify.NOTIFY_SOCKET_MODE }, options.notify_options ?? options)
  )
  if (socket instanceof Error) return { ok: false, code: 'config-invalid', message: socket.message }
  return { ok: true, socket }
}
export const drain_entry_notify = async (entry, options = {}) => {
  if (entry.notify_socket === null) return []
  const notify_options = options.notify_options ?? options
  const ready = await attempt(() => notify.poll_notify(entry.notify_socket, notify_options)).catch(the_error)
  if (ready !== true) return []
  const messages = await attempt(() => notify.drain_notify(entry.notify_socket, notify_options)).catch(the_error)
  return Array.isArray(messages) ? messages : []
}
export const entry_triggered = async (entry, options = {}) => {
  if (entry.listeners.length === 0) return false
  const listener = await attempt(() => activation.poll_listeners(entry.listeners, options.listener_options ?? options))
    .catch(the_error)
  return listener !== null && !(listener instanceof Error)
}
export const close_service_links = async (entry, options = {}) => {
  if (entry.listeners.length > 0) {
    await attempt(() => activation.close_listeners(entry.listeners, options.listener_options ?? options)).catch(
      the_error,
    )
    entry.listeners = []
  }
  if (entry.notify_socket !== null) {
    await attempt(() => notify.close_notify_socket(entry.notify_socket, options.notify_options ?? options)).catch(
      the_error,
    )
    entry.notify_socket = null
  }
  return null
}
export const release_service_links = async (entry, options = {}) => {
  if (entry.listeners.length > 0) {
    const listeners = entry.listeners
    await attempt(() => activation.unlink_listeners(listeners, options.listener_options ?? options)).catch(the_error)
    await attempt(() => activation.close_listeners(listeners, options.listener_options ?? options)).catch(the_error)
    entry.listeners = []
  }
  if (entry.notify_socket !== null) {
    await attempt(() => notify.close_notify_socket(entry.notify_socket, options.notify_options ?? options)).catch(
      the_error,
    )
    entry.notify_socket = null
  }
  return null
}
export { noop }
