import { validate_bus_name } from '../dbus/validate.js'
import { DRIVER_NAME, ERROR_NAMES } from './errors.js'
import { check_name, expect_signature, lookup_name } from './driver-util.js'
const lookup_connection = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return { done: true, value: null }
  const name = message.body[0]
  if (!check_name(server, conn, message, name, validate_bus_name)) return { done: true, value: null }
  if (name === DRIVER_NAME) {
    return { done: false, value: { peer: { pid: server.self_pid ?? 0, uid: server.self_uid ?? 0, gid: 0 } } }
  }
  const target = server.names.resolve_connection(name)
  if (target === null) {
    server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owner of name '${name}': no such name`)
    return { done: true, value: null }
  }
  return { done: false, value: target }
}
const handle_list_queued_owners = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_bus_name)
  if (name === null) return 0
  const owners = server.names.list_queued_owners(name)
  if (owners === null) {
    return server.error(
      conn,
      message,
      ERROR_NAMES.NameHasNoOwner,
      `Could not get owners of name '${name}': no such name`,
    )
  }
  server.reply(conn, message, 'as', [owners])
  return 1
}
const handle_unix_user = (server, conn, message) => {
  const found = lookup_connection(server, conn, message)
  if (found.done) return 0
  const uid = found.value.peer?.uid
  if (!Number.isInteger(uid)) return server.error(conn, message, ERROR_NAMES.Failed, 'Unix user id is not available')
  server.reply(conn, message, 'u', [uid])
  return 1
}
const handle_unix_pid = (server, conn, message) => {
  const found = lookup_connection(server, conn, message)
  if (found.done) return 0
  const pid = found.value.peer?.pid
  if (!Number.isInteger(pid)) return server.error(conn, message, ERROR_NAMES.Failed, 'Process id is not available')
  server.reply(conn, message, 'u', [pid])
  return 1
}
const handle_empty_bytes = (server, conn, message) => {
  const found = lookup_connection(server, conn, message)
  if (found.done) return 0
  server.reply(conn, message, 'ay', [new Uint8Array(0)])
  return 1
}
const handle_credentials = (server, conn, message) => {
  const found = lookup_connection(server, conn, message)
  if (found.done) return 0
  const peer = found.value.peer ?? {}
  const credentials = new Map()
  for (const [key, value] of [['UnixUserID', peer.uid], ['ProcessID', peer.pid], ['UnixGroupID', peer.gid]]) {
    if (Number.isInteger(value)) credentials.set(key, { signature: 'u', value })
  }
  server.reply(conn, message, 'a{sv}', [credentials])
  return 1
}
export const CONNECTION_HANDLERS = {
  ListQueuedOwners: handle_list_queued_owners,
  GetConnectionUnixUser: handle_unix_user,
  GetConnectionUnixProcessID: handle_unix_pid,
  GetAdtAuditSessionData: handle_empty_bytes,
  GetConnectionSELinuxSecurityContext: handle_empty_bytes,
  GetConnectionCredentials: handle_credentials,
}
