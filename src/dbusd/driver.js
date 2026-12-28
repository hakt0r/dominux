import { parse_match } from '../dbus/match.js'
import { validate_bus_name, validate_well_known_name } from '../dbus/validate.js'
import {
  DRIVER_INTERFACE,
  DRIVER_NAME,
  DRIVER_PATH,
  ERROR_NAMES,
  INTROSPECTABLE_INTERFACE,
  MONITORING_INTERFACE,
  PEER_INTERFACE,
  PROPERTIES_INTERFACE,
} from './errors.js'
import { check_name, expect_signature } from './driver_util.js'
import { dispatch_admin, handle_become_monitor } from './driver_admin.js'
import { dispatch_connection } from './driver_conn.js'
import { dispatch_introspectable, dispatch_peer, dispatch_properties } from './driver_props.js'

const MAIN_MEMBERS = new Set([
  'Hello',
  'RequestName',
  'ReleaseName',
  'ListNames',
  'NameHasOwner',
  'GetNameOwner',
  'AddMatch',
  'RemoveMatch',
  'GetId',
])

const ADMIN_MEMBERS = new Set([
  'StartServiceByName',
  'UpdateActivationEnvironment',
  'ListActivatableNames',
  'ReloadConfig',
])

const CONNECTION_MEMBERS = new Set([
  'ListQueuedOwners',
  'GetConnectionUnixUser',
  'GetConnectionUnixProcessID',
  'GetAdtAuditSessionData',
  'GetConnectionSELinuxSecurityContext',
  'GetConnectionCredentials',
])

const PEER_MEMBERS = new Set(['Ping', 'GetMachineId'])

const handle_hello = (server, conn, message) => {
  if (conn.hello_done) {
    return server.error(conn, message, ERROR_NAMES.Failed, 'Already handled a Hello message')
  }
  if (!expect_signature(server, conn, message, '')) return 0
  const unique = server.names.bind_unique(conn)
  conn.hello_done = true
  server.reply(conn, message, 's', [unique])
  server.signals.owner_changed(unique, '', unique)
  server.signals.acquired(conn, unique)
  return 1
}

const handle_request_name = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'su')) return 0
  const [name, flags] = message.body
  if (name === DRIVER_NAME) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'Cannot acquire the bus driver name')
  }
  if (!check_name(server, conn, message, name, validate_well_known_name)) return 0
  if (!server.policy.allow_own(conn, name)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, `Rejected ownership of ${name}`)
  }
  const reply = server.names.request_name(conn, name, flags >>> 0)
  server.reply(conn, message, 'u', [reply])
  if (reply === 1 || reply === 4) server.flush_pending_calls(name)
  return 1
}

const handle_release_name = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const [name] = message.body
  if (!check_name(server, conn, message, name, validate_well_known_name)) return 0
  const reply = server.names.release_name(conn, name)
  server.reply(conn, message, 'u', [reply])
  return 1
}

const handle_list_names = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 'as', [server.names.list_names()])
  return 1
}

const handle_name_has_owner = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const [name] = message.body
  if (!check_name(server, conn, message, name, validate_bus_name)) return 0
  server.reply(conn, message, 'b', [server.names.has_owner(name)])
  return 1
}

const handle_get_name_owner = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const [name] = message.body
  if (!check_name(server, conn, message, name, validate_bus_name)) return 0
  const owner = server.names.owner_of(name)
  if (owner === null) {
    return server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owner of name '${name}': no such name`)
  }
  server.reply(conn, message, 's', [owner])
  return 1
}

const handle_add_match = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const text = message.body[0]
  const parsed = parse_match(text)
  if (parsed instanceof Error) return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, parsed.message)
  if (parsed.eavesdrop === true && !server.policy.allow_eavesdrop(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'Eavesdropping is not allowed')
  }
  const result = conn.add_match(text)
  if (result.error === 'invalid') {
    return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, result.detail.message)
  }
  if (result.error === 'limits') {
    return server.error(conn, message, ERROR_NAMES.LimitsExceeded, 'Too many match rules')
  }
  server.reply(conn, message, '', [])
  return 1
}

const handle_remove_match = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const result = conn.remove_match(message.body[0])
  if (result.error === 'invalid') {
    return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, result.detail.message)
  }
  if (result.error === 'missing') {
    return server.error(conn, message, ERROR_NAMES.MatchRuleNotFound, 'Match rule not found')
  }
  server.reply(conn, message, '', [])
  return 1
}

const handle_get_id = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 's', [server.guid])
  return 1
}

const dispatch_main = (server, conn, message) => {
  const member = message.fields.member
  if (ADMIN_MEMBERS.has(member)) return dispatch_admin(server, conn, message)
  if (CONNECTION_MEMBERS.has(member)) return dispatch_connection(server, conn, message)
  switch (member) {
    case 'Hello':
      return handle_hello(server, conn, message)
    case 'RequestName':
      return handle_request_name(server, conn, message)
    case 'ReleaseName':
      return handle_release_name(server, conn, message)
    case 'ListNames':
      return handle_list_names(server, conn, message)
    case 'NameHasOwner':
      return handle_name_has_owner(server, conn, message)
    case 'GetNameOwner':
      return handle_get_name_owner(server, conn, message)
    case 'AddMatch':
      return handle_add_match(server, conn, message)
    case 'RemoveMatch':
      return handle_remove_match(server, conn, message)
    case 'GetId':
      return handle_get_id(server, conn, message)
    default:
      return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${member}`)
  }
}

const dispatch_monitoring = (server, conn, message) => {
  if (message.fields.member === 'BecomeMonitor') return handle_become_monitor(server, conn, message)
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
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
    return server.error(
      conn,
      message,
      ERROR_NAMES.UnknownObject,
      `No such object path '${message.fields.path}'`,
    )
  }
  if (iface === undefined) return dispatch_without_interface(server, conn, message)
  if (iface === DRIVER_INTERFACE) return dispatch_main(server, conn, message)
  if (iface === PROPERTIES_INTERFACE) return dispatch_properties(server, conn, message)
  if (iface === INTROSPECTABLE_INTERFACE) return dispatch_introspectable(server, conn, message)
  if (iface === PEER_INTERFACE) return dispatch_peer(server, conn, message)
  if (iface === MONITORING_INTERFACE) return dispatch_monitoring(server, conn, message)
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown interface ${iface}`)
}
