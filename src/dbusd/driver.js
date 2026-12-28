import { parse_match } from '../dbus/match.js'
import {
  DRIVER_INTERFACE,
  DRIVER_PATH,
  ERROR_NAMES,
  INTROSPECTABLE_INTERFACE,
  MONITORING_INTERFACE,
  PEER_INTERFACE,
  PROPERTIES_INTERFACE,
} from './errors.js'
import { expect_signature } from './driver-util.js'
import { ADMIN_HANDLERS, MAIN_HANDLERS } from './driver-main.js'
import { CONNECTION_HANDLERS } from './driver-connection.js'
import { dispatch_introspectable, dispatch_peer, dispatch_properties } from './driver-properties.js'
const MAIN_MEMBERS = new Set(Object.keys(MAIN_HANDLERS))
const ADMIN_MEMBERS = new Set(Object.keys(ADMIN_HANDLERS))
const CONNECTION_MEMBERS = new Set(Object.keys(CONNECTION_HANDLERS))
const PEER_MEMBERS = new Set(['Ping', 'GetMachineId'])
const parse_monitor_rules = (rules) => {
  const parsed = []
  for (const text of rules ?? []) {
    const rule = parse_match(text)
    if (rule instanceof Error) return rule
    parsed.push(rule)
  }
  return parsed
}
const handle_become_monitor = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'asu')) return 0
  if (!server.policy.allow_monitor(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'BecomeMonitor is not allowed')
  }
  const [rule_texts, flags] = message.body
  if ((flags >>> 0) !== 0) {
    return server.error(conn, message, ERROR_NAMES.InvalidArgs, 'BecomeMonitor flags must be zero')
  }
  const rules = parse_monitor_rules(rule_texts)
  if (rules instanceof Error) return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, rules.message)
  conn.entering_monitor = true
  conn.matches.clear()
  server.names.release_connection(conn)
  conn.monitor_rules = rules
  server.reply(conn, message, '', [])
  conn.unique_name = null
  conn.entering_monitor = false
  conn.monitor = true
  return 1
}
const dispatch_member = (server, conn, message, handlers) => {
  const member = message.fields.member
  const handler = handlers[member]
  return handler === undefined
    ? server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${member}`)
    : handler(server, conn, message)
}
const dispatch_main = (server, conn, message) => {
  const member = message.fields.member
  if (ADMIN_MEMBERS.has(member)) return dispatch_member(server, conn, message, ADMIN_HANDLERS)
  if (CONNECTION_MEMBERS.has(member)) return dispatch_member(server, conn, message, CONNECTION_HANDLERS)
  return dispatch_member(server, conn, message, MAIN_HANDLERS)
}
const dispatch_without_interface = (server, conn, message) => {
  const member = message.fields.member
  if (MAIN_MEMBERS.has(member) || ADMIN_MEMBERS.has(member) || CONNECTION_MEMBERS.has(member)) {
    return dispatch_main(server, conn, message)
  }
  if (PEER_MEMBERS.has(member)) return dispatch_peer(server, conn, message)
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${member}`)
}
export const handle_driver = (server, conn, message) => {
  const iface = message.fields.interface
  if (message.fields.path !== DRIVER_PATH) {
    if (iface === INTROSPECTABLE_INTERFACE) return dispatch_introspectable(server, conn, message)
    if (iface === PEER_INTERFACE) return dispatch_peer(server, conn, message)
    return server.error(conn, message, ERROR_NAMES.UnknownObject, `No such object path '${message.fields.path}'`)
  }
  if (iface === undefined) return dispatch_without_interface(server, conn, message)
  if (iface === DRIVER_INTERFACE) return dispatch_main(server, conn, message)
  if (iface === PROPERTIES_INTERFACE) return dispatch_properties(server, conn, message)
  if (iface === INTROSPECTABLE_INTERFACE) return dispatch_introspectable(server, conn, message)
  if (iface === PEER_INTERFACE) return dispatch_peer(server, conn, message)
  if (iface === MONITORING_INTERFACE) {
    if (message.fields.member === 'BecomeMonitor') return handle_become_monitor(server, conn, message)
    return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
  }
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown interface ${iface}`)
}
