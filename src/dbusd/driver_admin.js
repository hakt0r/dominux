import { parse_match } from '../dbus/match.js'
import { validate_well_known_name } from '../dbus/validate.js'
import { ERROR_NAMES } from './errors.js'
import { check_name, expect_signature } from './driver_util.js'

const handle_list_activatable = (server, conn, message) => {
  if (!expect_signature(server, conn, message, '')) return 0
  server.reply(conn, message, 'as', [server.activator_names()])
  return 1
}

const handle_start_service = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'su')) return 0
  const [name] = message.body
  if (!check_name(server, conn, message, name, validate_well_known_name)) return 0
  if (server.names.has_owner(name)) {
    server.reply(conn, message, 'u', [2])
    return 1
  }
  if (!server.activator_has(name)) {
    return server.error(conn, message, ERROR_NAMES.ServiceUnknown, `The name ${name} was not provided by any .service files`)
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
  }, (error) => {
    server.error(conn, message, ERROR_NAMES.SpawnFailed, error?.message ?? 'activation failed')
  })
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
  Promise.resolve(server.reload_config()).then(() => {
    server.reply(conn, message, '', [])
  }, (error) => {
    server.error(conn, message, ERROR_NAMES.Failed, error?.message ?? 'reload failed')
  })
  return 0
}

const parse_monitor_rules = (rules) => {
  const parsed = []
  for (const text of rules ?? []) {
    const rule = parse_match(text)
    if (rule instanceof Error) return rule
    parsed.push(rule)
  }
  return parsed
}

export const handle_become_monitor = (server, conn, message) => {
  if (!expect_signature(server, conn, message, 'asu')) return 0
  if (!server.policy.allow_monitor(conn)) {
    return server.error(conn, message, ERROR_NAMES.AccessDenied, 'BecomeMonitor is not allowed')
  }
  const [rule_texts, flags] = message.body
  if ((flags >>> 0) !== 0) {
    return server.error(conn, message, ERROR_NAMES.InvalidArgs, 'BecomeMonitor flags must be zero')
  }
  const rules = parse_monitor_rules(rule_texts)
  if (rules instanceof Error) {
    return server.error(conn, message, ERROR_NAMES.MatchRuleInvalid, rules.message)
  }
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

export const dispatch_admin = (server, conn, message) => {
  switch (message.fields.member) {
    case 'ListActivatableNames':
      return handle_list_activatable(server, conn, message)
    case 'StartServiceByName':
      return handle_start_service(server, conn, message)
    case 'UpdateActivationEnvironment':
      return handle_update_activation_environment(server, conn, message)
    case 'ReloadConfig':
      return handle_reload_config(server, conn, message)
    default:
      return server.error(conn, message, ERROR_NAMES.UnknownMethod, `Unknown method ${message.fields.member}`)
  }
}
