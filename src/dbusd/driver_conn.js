import { validate_bus_name } from '../dbus/validate.js'
import {
  DRIVER_NAME,
  ERROR_NAMES,
} from './errors.js'
import { check_name, expect_signature } from './driver_util.js'

const the_name = (body) => body[0]

const lookup = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return { done: true, value: null }
  const name = the_name(message.body)
  if (!check_name(server, conn, message, name, validate_bus_name)) return { done: true, value: null }
  if (name === DRIVER_NAME) {
    const uid = Number.isInteger(server.self_uid) ? server.self_uid : 0
    const pid = Number.isInteger(server.self_pid) ? server.self_pid : 0
    return { done: false, value: { peer: { pid, uid, gid: 0 } } }
  }
  const target = server.names.resolve_connection(name)
  if (target === null) {
    server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owner of name '${name}': no such name`)
    return { done: true, value: null }
  }
  return { done: false, value: target }
}

const handle_list_queued_owners = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const name = the_name(message.body)
  if (!check_name(server, conn, message, name, validate_bus_name)) return 0
  const owners = server.names.list_queued_owners(name)
  if (owners === null) {
    return server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owners of name '${name}': no such name`)
  }
  server.reply(conn, message, 'as', [owners])
  return 1
}

const handle_unix_user = (server, conn, message) => {
  const found = lookup(server, conn, message)
  if (found.done) return 0
  const uid = found.value.peer?.uid
  if (!Number.isInteger(uid)) return server.error(conn, message, ERROR_NAMES.Failed, 'Unix user id is not available')
  server.reply(conn, message, 'u', [uid])
  return 1
}

const handle_unix_pid = (server, conn, message) => {
  const found = lookup(server, conn, message)
  if (found.done) return 0
  const pid = found.value.peer?.pid
  if (!Number.isInteger(pid)) return server.error(conn, message, ERROR_NAMES.Failed, 'Process id is not available')
  server.reply(conn, message, 'u', [pid])
  return 1
}

const handle_empty_bytes = (server, conn, message) => {
  const found = lookup(server, conn, message)
  if (found.done) return 0
  server.reply(conn, message, 'ay', [new Uint8Array(0)])
  return 1
}

const handle_credentials = (server, conn, message) => {
  const found = lookup(server, conn, message)
  if (found.done) return 0
  const peer = found.value.peer ?? {}
  const credentials = new Map()
  if (Number.isInteger(peer.uid)) credentials.set('UnixUserID', { signature: 'u', value: peer.uid })
  if (Number.isInteger(peer.pid)) credentials.set('ProcessID', { signature: 'u', value: peer.pid })
  if (Number.isInteger(peer.gid)) credentials.set('UnixGroupID', { signature: 'u', value: peer.gid })
  server.reply(conn, message, 'a{sv}', [credentials])
  return 1
}

export const dispatch_connection = (server, conn, message) => {
  switch (message.fields.member) {
    case 'ListQueuedOwners':
      return handle_list_queued_owners(server, conn, message)
    case 'GetConnectionUnixUser':
      return handle_unix_user(server, conn, message)
    case 'GetConnectionUnixProcessID':
      return handle_unix_pid(server, conn, message)
    case 'GetAdtAuditSessionData':
      return handle_empty_bytes(server, conn, message)
    case 'GetConnectionSELinuxSecurityContext':
      return handle_empty_bytes(server, conn, message)
    case 'GetConnectionCredentials':
      return handle_credentials(server, conn, message)
    default:
      return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
  }
}
