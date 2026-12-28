import { DRIVER_INTERFACE, ERROR_NAMES } from './errors.js'
import { INTROSPECT_XML, ROOT_INTROSPECT_XML } from './driver-xml.js'
import { expect_signature } from './driver-util.js'
const driver_properties = (server) => ({
  Features: { signature: 'as', value: server.features },
  Interfaces: { signature: 'as', value: server.interfaces },
})
const handle_properties_get = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'ss')) return 0
  const [iface, name] = message.body
  if (iface !== DRIVER_INTERFACE) {
    return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`)
  }
  const properties = driver_properties(server)
  if (!Object.hasOwn(properties, name)) {
    return server.error(conn, message, ERROR_NAMES.UnknownProperty, `Unknown property ${name}`)
  }
  server.reply(conn, message, 'v', [properties[name]])
  return 1
}
const handle_properties_get_all = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const [iface] = message.body
  if (iface !== DRIVER_INTERFACE) {
    return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`)
  }
  server.reply(conn, message, 'a{sv}', [new Map(Object.entries(driver_properties(server)))])
  return 1
}
const handle_properties_set = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'ssv')) return 0
  const [iface, name] = message.body
  if (iface !== DRIVER_INTERFACE) {
    return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`)
  }
  if (!Object.hasOwn(driver_properties(server), name)) {
    return server.error(conn, message, ERROR_NAMES.UnknownProperty, `Unknown property ${name}`)
  }
  return server.error(conn, message, ERROR_NAMES.PropertyReadOnly, `Property ${name} is read-only`)
}
const PROPERTY_HANDLERS = {
  Get: handle_properties_get,
  GetAll: handle_properties_get_all,
  Set: handle_properties_set,
}
export const dispatch_properties = (server, conn, message) => {
  const handler = PROPERTY_HANDLERS[message.fields.member]
  return handler === undefined
    ? server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
    : handler(server, conn, message)
}
export const dispatch_introspectable = (server, conn, message) => {
  if (message.fields.member !== 'Introspect') {
    return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
  }
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 's', [message.fields.path === '/' ? ROOT_INTROSPECT_XML : INTROSPECT_XML])
  return 1
}
const handle_ping = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, '', [])
  return 1
}
const handle_get_machine_id = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 's', [server.machine_id])
  return 1
}
export const dispatch_peer = (server, conn, message) => {
  if (message.fields.member === 'Ping') return handle_ping(server, conn, message)
  if (message.fields.member === 'GetMachineId') return handle_get_machine_id(server, conn, message)
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
}
