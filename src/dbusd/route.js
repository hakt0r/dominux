import { build_message, replace_sender } from '../dbus/message.js'
import { matches } from '../dbus/match.js'
import { handle_driver } from './driver.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, ERROR_NAMES } from './errors.js'
const NO_AUTO_START = 2
const DRIVER_FIELDS = Object.freeze({ path: DRIVER_PATH, interface: DRIVER_INTERFACE, sender: DRIVER_NAME })
export const deliver = (server, conn, bytes, batch = null) => {
  if (conn === null || conn === undefined || conn.closed || conn.closing) return false
  if (conn.enqueue(bytes, batch)) return true
  server.disconnect(conn, 'queue_overflow')
  return false
}
const match_options = (server) => ({ owner_of: (name) => server.names.owner_of(name) })
const has_eavesdrop = (conn, message, options) =>
  [...conn.matches.values()].some((entry) => entry.rule.eavesdrop === true && matches(entry.rule, message, options))
const connections_of = (server) => [...server.connections.values()]
const active = (conn) => !conn.closed && !conn.closing
const broadcast = (server, bytes, message, batch = null, delivered = new Set()) => {
  const options = match_options(server)
  let count = 0
  for (const conn of connections_of(server)) {
    if (!active(conn) || !conn.hello_done || conn.monitor || conn.matches.size === 0) continue
    if (!server.policy.allow_receive(conn, message)) continue
    if (![...conn.matches.values()].some((entry) => matches(entry.rule, message, options))) continue
    if (deliver(server, conn, bytes, batch)) {
      delivered.add(conn)
      count += 1
    }
  }
  return count
}
const deliver_monitors = (server, bytes, message, batch = null, source = null) => {
  const options = match_options(server)
  let count = 0
  for (const conn of connections_of(server)) {
    if (!conn.monitor || !active(conn) || conn === source) continue
    const hit = conn.monitor_rules.length === 0 || conn.monitor_rules.some((rule) => matches(rule, message, options))
    if (hit && deliver(server, conn, bytes, batch)) count += 1
  }
  return count
}
const deliver_eavesdroppers = (server, bytes, message, batch, delivered, source) => {
  const options = match_options(server)
  let count = 0
  for (const conn of connections_of(server)) {
    if (!active(conn) || !conn.hello_done || conn.monitor) continue
    if (conn === source || delivered.has(conn) || conn.matches.size === 0) continue
    if (!server.policy.allow_receive(conn, message) || !has_eavesdrop(conn, message, options)) continue
    if (!server.policy.allow_eavesdrop(conn)) continue
    if (deliver(server, conn, bytes, batch)) {
      delivered.add(conn)
      count += 1
    }
  }
  return count
}
const deliver_driver_message = (server, target, bytes, message) => {
  const delivered = new Set()
  if (target !== null && server.policy.allow_receive(target, message) && deliver(server, target, bytes)) {
    delivered.add(target)
  }
  deliver_eavesdroppers(server, bytes, message, null, delivered, null)
  deliver_monitors(server, bytes, message, null, null)
  return delivered.size
}
export const emit_driver_signal = (server, member, signature, body, target = null) => {
  const fields = { ...DRIVER_FIELDS, member }
  if (target !== null) fields.destination = target.unique_name
  const bytes = build_message({ ...fields, type: 'signal', serial: server.next_serial(), signature, body })
  const message = { type: 'signal', fields, signature, body }
  if (target !== null) return deliver_driver_message(server, target, bytes, message)
  const delivered = new Set()
  const count = broadcast(server, bytes, message, null, delivered)
  deliver_eavesdroppers(server, bytes, message, null, delivered, null)
  deliver_monitors(server, bytes, message, null, null)
  return count
}
const route_to = (server, wire, message, batch, delivered) => {
  const destination = message.fields.destination
  if (typeof destination !== 'string' || destination === '' || destination === DRIVER_NAME) return 0
  const target = server.names.resolve_connection(destination)
  if (target === null || !server.policy.allow_receive(target, message)) return 0
  if (deliver(server, target, wire, batch)) delivered.add(target)
  return 1
}
const route_call = (server, conn, wire, message, batch, delivered) => {
  const destination = message.fields.destination
  if (typeof destination !== 'string' || destination === '') {
    return server.error(conn, message, ERROR_NAMES.InvalidArgs, 'Method call has no destination')
  }
  const known_service = server.activator !== null && server.activator.has(destination)
  if (!server.policy.allow_send(conn, message, { known_service })) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, `Rejected send to ${destination}`)
  }
  const target = server.names.resolve_connection(destination)
  if (target === null) {
    if ((message.flags & NO_AUTO_START) !== 0) {
      return server.error(
        conn,
        message,
        ERROR_NAMES.ServiceUnknown,
        `The name ${destination} was not provided by any .service files`,
      )
    }
    const queued = server.queue_activation_call(destination, conn, wire, message, batch)
    if (queued === 'queued') return 0
    if (queued === 'limits') {
      return server.error(conn, message, ERROR_NAMES.LimitsExceeded, 'Too many pending activation calls')
    }
    return server.error(
      conn,
      message,
      ERROR_NAMES.ServiceUnknown,
      `The name ${destination} was not provided by any .service files`,
    )
  }
  if (!server.policy.allow_receive(target, message)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, `Rejected receive by ${destination}`)
  }
  server.track_call(conn, target, message)
  if (deliver(server, target, wire, batch)) delivered.add(target)
  return 1
}
const route_signal = (server, conn, wire, message, batch, delivered) => {
  if (!server.policy.allow_send(conn, message, { known_service: false })) return 0
  const destination = message.fields.destination
  if (typeof destination !== 'string' || destination === '') return broadcast(server, wire, message, batch, delivered)
  return route_to(server, wire, message, batch, delivered)
}
const route_reply = (server, conn, wire, message, batch, delivered) => {
  const destination = message.fields.destination
  if (typeof destination !== 'string' || destination === '') return 0
  if (!server.policy.allow_send(conn, message, { known_service: false })) return 0
  const caller = server.names.resolve_connection(destination)
  if (caller !== null && Number.isInteger(message.fields.replySerial)) {
    server.settle_call(conn, caller, message.fields.replySerial)
  }
  return route_to(server, wire, message, batch, delivered)
}
const ROUTES = Object.freeze({
  method_call: route_call,
  signal: route_signal,
  method_return: route_reply,
  error: route_reply,
})
export const dispatch_message = (server, conn, frame, message, batch = null) => {
  if (conn.monitor) {
    server.disconnect(conn, 'monitor_send')
    return 0
  }
  const wire = replace_sender(frame, conn.unique_name, { max_length: server.max_message_length })
  if (wire instanceof Error) {
    server.disconnect(conn, 'malformed_sender')
    return 0
  }
  const routed = { ...message, fields: { ...message.fields, sender: conn.unique_name } }
  const delivered = new Set()
  if (message.type === 'method_call' && message.fields.destination === DRIVER_NAME) {
    if (!server.policy.allow_send(conn, message, { known_service: true })) {
      return server.error(conn, message, ERROR_NAMES.AccessDenied, 'Rejected send to the bus driver')
    }
    deliver_eavesdroppers(server, wire, routed, batch, delivered, conn)
    deliver_monitors(server, wire, routed, batch, conn)
    return handle_driver(server, conn, routed)
  }
  const route = ROUTES[message.type]
  const result = route === undefined ? 0 : route(server, conn, wire, routed, batch, delivered)
  deliver_eavesdroppers(server, wire, routed, batch, delivered, conn)
  deliver_monitors(server, wire, routed, batch, conn)
  return result
}
export const send_driver_reply = (server, target, bytes, message) =>
  deliver_driver_message(server, target, bytes, message)
