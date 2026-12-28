import {
  DRIVER_INTERFACE,
  ERROR_NAMES,
} from './errors.js'
import { expect_signature } from './driver_util.js'

const INTROSPECT_XML = [
  '<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"',
  '"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">',
  '<node>',
  '  <interface name="org.freedesktop.DBus">',
  '    <method name="Hello"><arg direction="out" type="s"/></method>',
  '    <method name="RequestName"><arg direction="in" type="s"/><arg direction="in" type="u"/><arg direction="out" type="u"/></method>',
  '    <method name="ReleaseName"><arg direction="in" type="s"/><arg direction="out" type="u"/></method>',
  '    <method name="StartServiceByName"><arg direction="in" type="s"/><arg direction="in" type="u"/><arg direction="out" type="u"/></method>',
  '    <method name="UpdateActivationEnvironment"><arg direction="in" type="a{ss}"/></method>',
  '    <method name="NameHasOwner"><arg direction="in" type="s"/><arg direction="out" type="b"/></method>',
  '    <method name="ListNames"><arg direction="out" type="as"/></method>',
  '    <method name="ListActivatableNames"><arg direction="out" type="as"/></method>',
  '    <method name="AddMatch"><arg direction="in" type="s"/></method>',
  '    <method name="RemoveMatch"><arg direction="in" type="s"/></method>',
  '    <method name="GetNameOwner"><arg direction="in" type="s"/><arg direction="out" type="s"/></method>',
  '    <method name="ListQueuedOwners"><arg direction="in" type="s"/><arg direction="out" type="as"/></method>',
  '    <method name="GetConnectionUnixUser"><arg direction="in" type="s"/><arg direction="out" type="u"/></method>',
  '    <method name="GetConnectionUnixProcessID"><arg direction="in" type="s"/><arg direction="out" type="u"/></method>',
  '    <method name="GetAdtAuditSessionData"><arg direction="in" type="s"/><arg direction="out" type="ay"/></method>',
  '    <method name="GetConnectionSELinuxSecurityContext"><arg direction="in" type="s"/><arg direction="out" type="ay"/></method>',
  '    <method name="GetConnectionCredentials"><arg direction="in" type="s"/><arg direction="out" type="a{sv}"/></method>',
  '    <method name="ReloadConfig"/>',
  '    <method name="GetId"><arg direction="out" type="s"/></method>',
  '    <property name="Features" type="as" access="read"/>',
  '    <property name="Interfaces" type="as" access="read"/>',
  '    <signal name="NameOwnerChanged"><arg type="s"/><arg type="s"/><arg type="s"/></signal>',
  '    <signal name="NameLost"><arg type="s"/></signal>',
  '    <signal name="NameAcquired"><arg type="s"/></signal>',
  '    <signal name="ActivatableServicesChanged"/>',
  '  </interface>',
  '  <interface name="org.freedesktop.DBus.Monitoring">',
  '    <method name="BecomeMonitor"><arg direction="in" type="as"/><arg direction="in" type="u"/></method>',
  '  </interface>',
  '  <interface name="org.freedesktop.DBus.Properties">',
  '    <method name="Get"><arg direction="in" type="s"/><arg direction="in" type="s"/><arg direction="out" type="v"/></method>',
  '    <method name="GetAll"><arg direction="in" type="s"/><arg direction="out" type="a{sv}"/></method>',
  '    <method name="Set"><arg direction="in" type="s"/><arg direction="in" type="s"/><arg direction="in" type="v"/></method>',
  '  </interface>',
  '  <interface name="org.freedesktop.DBus.Introspectable">',
  '    <method name="Introspect"><arg direction="out" type="s"/></method>',
  '  </interface>',
  '  <interface name="org.freedesktop.DBus.Peer">',
  '    <method name="Ping"/>',
  '    <method name="GetMachineId"><arg direction="out" type="s"/></method>',
  '  </interface>',
  '</node>',
].join('\n')

const ROOT_INTROSPECT_XML = INTROSPECT_XML.replace('</node>', '  <node name="org/freedesktop/DBus"/>\n</node>')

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
  const map = new Map(Object.entries(driver_properties(server)))
  server.reply(conn, message, 'a{sv}', [map])
  return 1
}

const handle_properties_set = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'ssv')) return 0
  const [iface, name] = message.body
  if (iface !== DRIVER_INTERFACE) {
    return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`)
  }
  const properties = driver_properties(server)
  if (!Object.hasOwn(properties, name)) {
    return server.error(conn, message, ERROR_NAMES.UnknownProperty, `Unknown property ${name}`)
  }
  return server.error(conn, message, ERROR_NAMES.PropertyReadOnly, `Property ${name} is read-only`)
}

export const dispatch_properties = (server, conn, message) => {
  switch (message.fields.member) {
    case 'Get':
      return handle_properties_get(server, conn, message)
    case 'GetAll':
      return handle_properties_get_all(server, conn, message)
    case 'Set':
      return handle_properties_set(server, conn, message)
    default:
      return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
  }
}

export const dispatch_introspectable = (server, conn, message) => {
  if (message.fields.member !== 'Introspect') {
    return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
  }
  if (!expect_signature(server, conn, message, '')) return 0
  const xml = message.fields.path === '/' ? ROOT_INTROSPECT_XML : INTROSPECT_XML
  server.reply(conn, message, 's', [xml])
  return 1
}

export const dispatch_peer = (server, conn, message) => {
  const member = message.fields.member
  if (member === 'Ping') {
    if (!expect_signature(server, conn, message, '')) return 0
    server.reply(conn, message, '', [])
    return 1
  }
  if (member === 'GetMachineId') {
    if (!expect_signature(server, conn, message, '')) return 0
    server.reply(conn, message, 's', [server.machine_id])
    return 1
  }
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${member}`)
}
