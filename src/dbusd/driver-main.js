import { parse_match } from '../dbus/match.js'
import { validate_bus_name, validate_well_known_name } from '../dbus/validate.js'
import { DRIVER_NAME, ERROR_NAMES } from './errors.js'
import { check_name, expect_signature, lookup_name } from './driver-util.js'
const handle_hello = (server, conn, message) => {
  if (conn.hello_done) return server.error(conn, message, ERROR_NAMES.Failed, 'Already handled a Hello message')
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
  const name = lookup_name(server, conn, message, validate_well_known_name)
  if (name === null) return 0
  server.reply(conn, message, 'u', [server.names.release_name(conn, name)])
  return 1
}
const handle_list_names = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 'as', [server.names.list_names()])
  return 1
}
const handle_name_has_owner = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_bus_name)
  if (name === null) return 0
  server.reply(conn, message, 'b', [server.names.has_owner(name)])
  return 1
}
const handle_get_name_owner = (server, conn, message) => {
  const name = lookup_name(server, conn, message, validate_bus_name)
  if (name === null) return 0
  const owner = server.names.owner_of(name)
  if (owner === null) {
    return server.error(
      conn,
      message,
      ERROR_NAMES.NameHasNoOwner,
      `Could not get owner of name '${name}': no such name`,
    )
  }
  server.reply(conn, message, 's', [owner])
  return 1
}
const handle_add_match = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 's')) return 0
  const parsed = parse_match(message.body[0])
  if (parsed instanceof Error) return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, parsed.message)
  if (parsed.eavesdrop === true && !server.policy.allow_eavesdrop(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'Eavesdropping is not allowed')
  }
  const result = conn.add_match(message.body[0])
  if (result.error === 'invalid') {
    return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, result.detail.message)
  }
  if (result.error === 'limits') return server.error(conn, message, ERROR_NAMES.LimitsExceeded, 'Too many match rules')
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
const handle_list_activatable = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 'as', [server.activator_names()])
  return 1
}
const handle_start_service = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'su')) return 0
  const name = lookup_name(server, conn, message, validate_well_known_name, 'su')
  if (name === null) return 0
  if (server.names.has_owner(name)) {
    server.reply(conn, message, 'u', [2])
    return 1
  }
  if (!server.activator_has(name)) {
    return server.error(
      conn,
      message,
      ERROR_NAMES.ServiceUnknown,
      `The name ${name} was not provided by any .service files`,
    )
  }
  if (!server.policy.allow_start_service(conn, name)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, `Rejected activation of ${name}`)
  }
  Promise.resolve(server.start_service(name)).then((result) => {
    if (result instanceof Error) {
      server.error(conn, message, result.dbusName ?? ERROR_NAMES.SpawnFailed, result.message)
      return
    }
    server.reply(conn, message, 'u', [result.status === 'running' ? 2 : 1])
  }, (error) => server.error(conn, message, ERROR_NAMES.SpawnFailed, error?.message ?? 'activation failed'))
  return 0
}
const handle_update_activation_environment = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'a{ss}')) return 0
  if (!server.policy.allow_update_environment(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'UpdateActivationEnvironment is not allowed')
  }
  const entries = message.body[0]
  server.update_activation_environment(entries instanceof Map ? entries.entries() : Object.entries(entries ?? {}))
  server.reply(conn, message, '', [])
  return 1
}
const handle_reload_config = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  if (!server.policy.allow_reload(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'ReloadConfig is not allowed')
  }
  Promise.resolve(server.reload_config()).then(
    () => server.reply(conn, message, '', []),
    (error) => server.error(conn, message, ERROR_NAMES.Failed, error?.message ?? 'reload failed'),
  )
  return 0
}
export const MAIN_HANDLERS = {
  Hello: handle_hello,
  RequestName: handle_request_name,
  ReleaseName: handle_release_name,
  ListNames: handle_list_names,
  NameHasOwner: handle_name_has_owner,
  GetNameOwner: handle_get_name_owner,
  AddMatch: handle_add_match,
  RemoveMatch: handle_remove_match,
  GetId: handle_get_id,
}
export const ADMIN_HANDLERS = {
  ListActivatableNames: handle_list_activatable,
  StartServiceByName: handle_start_service,
  UpdateActivationEnvironment: handle_update_activation_environment,
  ReloadConfig: handle_reload_config,
}
