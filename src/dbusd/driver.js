import { parse_match } from '../dbus/match.js'; import { validate_bus_name, validate_well_known_name } from '../dbus/validate.js'; import {
  DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, ERROR_NAMES, INTROSPECTABLE_INTERFACE,
  MONITORING_INTERFACE, PEER_INTERFACE, PROPERTIES_INTERFACE, } from './errors.js'
const MAIN_MEMBERS = new Set(['Hello', 'RequestName', 'ReleaseName', 'ListNames', 'NameHasOwner', 'GetNameOwner', 'AddMatch', 'RemoveMatch', 'GetId']); const ADMIN_MEMBERS = new Set(['StartServiceByName', 'UpdateActivationEnvironment', 'ListActivatableNames', 'ReloadConfig']); const CONNECTION_MEMBERS = new Set([
  'ListQueuedOwners', 'GetConnectionUnixUser', 'GetConnectionUnixProcessID',
  'GetAdtAuditSessionData', 'GetConnectionSELinuxSecurityContext', 'GetConnectionCredentials',
]); const PEER_MEMBERS = new Set(['Ping', 'GetMachineId']); const INTROSPECT_XML = [
  '<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN"',
  '"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">',
  '<node>', '  <interface name="org.freedesktop.DBus">',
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
  '    <signal name="ActivatableServicesChanged"/>', '  </interface>',
  '  <interface name="org.freedesktop.DBus.Monitoring">',
  '    <method name="BecomeMonitor"><arg direction="in" type="as"/><arg direction="in" type="u"/></method>', '  </interface>',
  '  <interface name="org.freedesktop.DBus.Properties">',
  '    <method name="Get"><arg direction="in" type="s"/><arg direction="in" type="s"/><arg direction="out" type="v"/></method>',
  '    <method name="GetAll"><arg direction="in" type="s"/><arg direction="out" type="a{sv}"/></method>',
  '    <method name="Set"><arg direction="in" type="s"/><arg direction="in" type="s"/><arg direction="in" type="v"/></method>', '  </interface>',
  '  <interface name="org.freedesktop.DBus.Introspectable">',
  '    <method name="Introspect"><arg direction="out" type="s"/></method>', '  </interface>',
  '  <interface name="org.freedesktop.DBus.Peer">',
  '    <method name="Ping"/>',
  '    <method name="GetMachineId"><arg direction="out" type="s"/></method>', '  </interface>',
  '</node>',
].join('\n'); const ROOT_INTROSPECT_XML = INTROSPECT_XML.replace('</node>', '  <node name="org/freedesktop/DBus"/>\n</node>'); const expect_signature = (server, conn, message, signature) => {
  if (message.signature === signature) return true; server.error(conn, message, ERROR_NAMES.InvalidArgs, `Invalid arguments for ${message.fields.member}`); return false }
const check_name = (server, conn, message, name, validator) => {
  const error = validator(name); if (!(error instanceof Error)) return true; server.error(conn, message, ERROR_NAMES.InvalidArgs, error.message); return false }
const lookup_name = (server, conn, message, validator, signature = 's') => {
  if (!expect_signature(server, conn, message, signature)) return null; const [name] = message.body; return check_name(server, conn, message, name, validator) ? name : null }
const handle_hello = (server, conn, message) => {
  if (conn.hello_done) return server.error(conn, message, ERROR_NAMES.Failed, 'Already handled a Hello message'); if (!expect_signature(server, conn, message, '')) return 0; const unique = server.names.bind_unique(conn); conn.hello_done = true; server.reply(conn, message, 's', [unique]); server.signals.owner_changed(unique, '', unique); server.signals.acquired(conn, unique); return 1 }
const handle_request_name = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'su')) return 0; const [name, flags] = message.body; if (name === DRIVER_NAME) return server.error(conn, message, ERROR_NAMES.AccessDenied, 'Cannot acquire the bus driver name'); if (!check_name(server, conn, message, name, validate_well_known_name)) return 0; if (!server.policy.allow_own(conn, name)) return server.error(conn, message, ERROR_NAMES.AccessDenied, `Rejected ownership of ${name}`); const reply = server.names.request_name(conn, name, flags >>> 0); server.reply(conn, message, 'u', [reply]); if (reply === 1 || reply === 4) server.flush_pending_calls(name); return 1 }
const handle_release_name = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_well_known_name); if (name === null) return 0; server.reply(conn, message, 'u', [server.names.release_name(conn, name)]); return 1 }
const handle_list_names = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0; server.reply(conn, message, 'as', [server.names.list_names()]); return 1 }
const handle_name_has_owner = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_bus_name); if (name === null) return 0; server.reply(conn, message, 'b', [server.names.has_owner(name)]); return 1 }
const handle_get_name_owner = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_bus_name); if (name === null) return 0; const owner = server.names.owner_of(name); if (owner === null) return server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owner of name '${name}': no such name`); server.reply(conn, message, 's', [owner]); return 1 }
const handle_add_match = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0; const parsed = parse_match(message.body[0]); if (parsed instanceof Error) return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, parsed.message); if (parsed.eavesdrop === true && !server.policy.allow_eavesdrop(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'Eavesdropping is not allowed') }
  const result = conn.add_match(message.body[0]); if (result.error === 'invalid') return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, result.detail.message); if (result.error === 'limits') return server.error(conn, message, ERROR_NAMES.LimitsExceeded, 'Too many match rules'); server.reply(conn, message, '', []); return 1 }
const handle_remove_match = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0; const result = conn.remove_match(message.body[0]); if (result.error === 'invalid') return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, result.detail.message); if (result.error === 'missing') return server.error(conn, message, ERROR_NAMES.MatchRuleNotFound, 'Match rule not found'); server.reply(conn, message, '', []); return 1 }
const handle_get_id = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0; server.reply(conn, message, 's', [server.guid]); return 1 }
const handle_list_activatable = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0; server.reply(conn, message, 'as', [server.activator_names()]); return 1 }
const handle_start_service = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'su')) return 0; const name = lookup_name(server, conn, message, validate_well_known_name, 'su'); if (name === null) return 0; if (server.names.has_owner(name)) {
    server.reply(conn, message, 'u', [2]); return 1 }
  if (!server.activator_has(name)) return server.error(conn, message, ERROR_NAMES.ServiceUnknown, `The name ${name} was not provided by any .service files`); if (!server.policy.allow_start_service(conn, name)) return server.error(conn, message, ERROR_NAMES.AccessDenied, `Rejected activation of ${name}`); Promise.resolve(server.start_service(name)).then((result) => {
    if (result instanceof Error) {
      server.error(conn, message, result.dbusName ?? ERROR_NAMES.SpawnFailed, result.message); return }
    server.reply(conn, message, 'u', [result.status === 'running' ? 2 : 1]) }, (error) => server.error(conn, message, ERROR_NAMES.SpawnFailed, error?.message ?? 'activation failed'))
  return 0 }
const handle_update_activation_environment = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'a{ss}')) return 0; if (!server.policy.allow_update_environment(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'UpdateActivationEnvironment is not allowed') }
  const entries = message.body[0]; server.update_activation_environment(entries instanceof Map ? entries.entries() : Object.entries(entries ?? {})); server.reply(conn, message, '', []); return 1 }
const handle_reload_config = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0; if (!server.policy.allow_reload(conn)) return server.error(conn, message, ERROR_NAMES.AccessDenied, 'ReloadConfig is not allowed'); Promise.resolve(server.reload_config()).then(() => server.reply(conn, message, '', []),
    (error) => server.error(conn, message, ERROR_NAMES.Failed, error?.message ?? 'reload failed'))
  return 0 }
const parse_monitor_rules = (rules) => {
  const parsed = []; for (const text of rules ?? []) {
    const rule = parse_match(text); if (rule instanceof Error) return rule; parsed.push(rule) }
  return parsed }
const handle_become_monitor = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'asu')) return 0; if (!server.policy.allow_monitor(conn)) return server.error(conn, message, ERROR_NAMES.AccessDenied, 'BecomeMonitor is not allowed'); const [rule_texts, flags] = message.body; if ((flags >>> 0) !== 0) return server.error(conn, message, ERROR_NAMES.InvalidArgs, 'BecomeMonitor flags must be zero'); const rules = parse_monitor_rules(rule_texts); if (rules instanceof Error) return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, rules.message); conn.entering_monitor = true; conn.matches.clear(); server.names.release_connection(conn); conn.monitor_rules = rules; server.reply(conn, message, '', []); conn.unique_name = null; conn.entering_monitor = false; conn.monitor = true; return 1 }
const lookup_connection = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return { done: true, value: null }
  const name = message.body[0]; if (!check_name(server, conn, message, name, validate_bus_name)) return { done: true, value: null }; if (name === DRIVER_NAME) {
    return { done: false, value: { peer: { pid: server.self_pid ?? 0, uid: server.self_uid ?? 0, gid: 0 } } } }
  const target = server.names.resolve_connection(name); if (target === null) {
    server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owner of name '${name}': no such name`); return { done: true, value: null } }
  return { done: false, value: target } }
const handle_list_queued_owners = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_bus_name); if (name === null) return 0; const owners = server.names.list_queued_owners(name); if (owners === null) return server.error(conn, message, ERROR_NAMES.NameHasNoOwner, `Could not get owners of name '${name}': no such name`); server.reply(conn, message, 'as', [owners]); return 1 }
const handle_unix_user = (server, conn, message) => {
  const found = lookup_connection(server, conn, message); if (found.done) return 0; const uid = found.value.peer?.uid; if (!Number.isInteger(uid)) return server.error(conn, message, ERROR_NAMES.Failed, 'Unix user id is not available'); server.reply(conn, message, 'u', [uid]); return 1 }
const handle_unix_pid = (server, conn, message) => {
  const found = lookup_connection(server, conn, message); if (found.done) return 0; const pid = found.value.peer?.pid; if (!Number.isInteger(pid)) return server.error(conn, message, ERROR_NAMES.Failed, 'Process id is not available'); server.reply(conn, message, 'u', [pid]); return 1 }
const handle_empty_bytes = (server, conn, message) => {
  const found = lookup_connection(server, conn, message); if (found.done) return 0; server.reply(conn, message, 'ay', [new Uint8Array(0)]); return 1 }
const handle_credentials = (server, conn, message) => {
  const found = lookup_connection(server, conn, message); if (found.done) return 0; const peer = found.value.peer ?? {}; const credentials = new Map(); for (const [key, value] of [['UnixUserID', peer.uid], ['ProcessID', peer.pid], ['UnixGroupID', peer.gid]]) {
    if (Number.isInteger(value)) credentials.set(key, { signature: 'u', value }) }
  server.reply(conn, message, 'a{sv}', [credentials]); return 1 }
const MAIN_HANDLERS = {
  Hello: handle_hello, RequestName: handle_request_name, ReleaseName: handle_release_name,
  ListNames: handle_list_names, NameHasOwner: handle_name_has_owner, GetNameOwner: handle_get_name_owner,
  AddMatch: handle_add_match, RemoveMatch: handle_remove_match, GetId: handle_get_id, }
const ADMIN_HANDLERS = {
  ListActivatableNames: handle_list_activatable, StartServiceByName: handle_start_service,
  UpdateActivationEnvironment: handle_update_activation_environment, ReloadConfig: handle_reload_config, }
const CONNECTION_HANDLERS = {
  ListQueuedOwners: handle_list_queued_owners, GetConnectionUnixUser: handle_unix_user,
  GetConnectionUnixProcessID: handle_unix_pid, GetAdtAuditSessionData: handle_empty_bytes,
  GetConnectionSELinuxSecurityContext: handle_empty_bytes, GetConnectionCredentials: handle_credentials, }
const dispatch_member = (server, conn, message, handlers) => {
  const member = message.fields.member; const handler = handlers[member]; return handler === undefined
    ? server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${member}`)
    : handler(server, conn, message) }
const dispatch_main = (server, conn, message) => {
  const member = message.fields.member; if (ADMIN_MEMBERS.has(member)) return dispatch_member(server, conn, message, ADMIN_HANDLERS); if (CONNECTION_MEMBERS.has(member)) return dispatch_member(server, conn, message, CONNECTION_HANDLERS); return dispatch_member(server, conn, message, MAIN_HANDLERS) }
const handle_ping = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0; server.reply(conn, message, '', []); return 1 }
const handle_get_machine_id = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0; server.reply(conn, message, 's', [server.machine_id]); return 1 }
const dispatch_peer = (server, conn, message) => {
  if (message.fields.member === 'Ping') return handle_ping(server, conn, message); if (message.fields.member === 'GetMachineId') return handle_get_machine_id(server, conn, message); return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`) }
const driver_properties = (server) => ({
  Features: { signature: 'as', value: server.features },
  Interfaces: { signature: 'as', value: server.interfaces }, })
const handle_properties_get = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'ss')) return 0; const [iface, name] = message.body; if (iface !== DRIVER_INTERFACE) return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`); const properties = driver_properties(server); if (!Object.hasOwn(properties, name)) return server.error(conn, message, ERROR_NAMES.UnknownProperty, `Unknown property ${name}`); server.reply(conn, message, 'v', [properties[name]]); return 1 }
const handle_properties_get_all = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0; const [iface] = message.body; if (iface !== DRIVER_INTERFACE) return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`); server.reply(conn, message, 'a{sv}', [new Map(Object.entries(driver_properties(server)))]); return 1 }
const handle_properties_set = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'ssv')) return 0; const [iface, name] = message.body; if (iface !== DRIVER_INTERFACE) return server.error(conn, message, ERROR_NAMES.UnknownInterface, `Unknown interface ${iface}`); if (!Object.hasOwn(driver_properties(server), name)) return server.error(conn, message, ERROR_NAMES.UnknownProperty, `Unknown property ${name}`); return server.error(conn, message, ERROR_NAMES.PropertyReadOnly, `Property ${name} is read-only`) }
const dispatch_properties = (server, conn, message) => {
  const handler = { Get: handle_properties_get, GetAll: handle_properties_get_all, Set: handle_properties_set }[message.fields.member]; return handler === undefined
    ? server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
    : handler(server, conn, message) }
const dispatch_introspectable = (server, conn, message) => {
  if (message.fields.member !== 'Introspect') {
    return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`) }
  if (!expect_signature(server, conn, message, '')) return 0; server.reply(conn, message, 's', [message.fields.path === '/' ? ROOT_INTROSPECT_XML : INTROSPECT_XML]); return 1 }
const dispatch_without_interface = (server, conn, message) => {
  const member = message.fields.member; if (MAIN_MEMBERS.has(member) || ADMIN_MEMBERS.has(member) || CONNECTION_MEMBERS.has(member)) return dispatch_main(server, conn, message); if (PEER_MEMBERS.has(member)) return dispatch_peer(server, conn, message); return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${member}`) }
export const handle_driver = (server, conn, message) => {
  const iface = message.fields.interface; if (message.fields.path !== DRIVER_PATH) {
    if (iface === INTROSPECTABLE_INTERFACE) return dispatch_introspectable(server, conn, message); if (iface === PEER_INTERFACE) return dispatch_peer(server, conn, message); return server.error(conn, message, ERROR_NAMES.UnknownObject, `No such object path '${message.fields.path}'`) }
  if (iface === undefined) return dispatch_without_interface(server, conn, message); if (iface === DRIVER_INTERFACE) return dispatch_main(server, conn, message); if (iface === PROPERTIES_INTERFACE) return dispatch_properties(server, conn, message); if (iface === INTROSPECTABLE_INTERFACE) return dispatch_introspectable(server, conn, message); if (iface === PEER_INTERFACE) return dispatch_peer(server, conn, message); if (iface === MONITORING_INTERFACE) {
    if (message.fields.member === 'BecomeMonitor') return handle_become_monitor(server, conn, message); return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`) }
  return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown interface ${iface}`) }
