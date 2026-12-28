import { read_services_config, write_services_config } from '../../service/config.js'
import { disable_unit, enable_unit, restart_unit, start_unit, stop_unit } from '../../service/systemd.js'
import { install_units, uninstall_units } from '../../service/install.js'
import { decide_manager } from '../../service/delegate.js'
import { SYSTEM_HINT } from '../../../src/service/privileges.js'
import { dbus_mutate, open_dbus_client } from '../../service/route.js'
import { resolve_service } from '../../service/resolve.js'
import { connect_control } from '../../../src/service/control.js'
import { attempt } from '../../../src/async.js'
import { entries_of, print_json } from './common.js'
import { close_client, resolved_of, resolved_rows } from './state.js'
import { config_path_of } from './deps.js'
import { print_status } from './view.js'
const control_socket_of = (deps) => {
  if (typeof deps.control_socket === 'string') return deps.control_socket
  if (typeof deps.control_path === 'string') return deps.control_path
  return typeof deps.runtime === 'string' && deps.runtime !== '' ? `${deps.runtime}/service.sock` : null
}
const normalize_response = (value, request) => {
  if (value instanceof Error) return value
  if (value !== null && typeof value === 'object' && typeof value.ok === 'boolean') return value
  return { id: request?.id ?? 1, ok: true, result: value }
}
const invoke_control = (control, request) =>
  attempt(() => (typeof control === 'function' ? control(request) : control.request(request)))
const transport_failure = (error) => {
  console.error(
    error?.code === 'not-running'
      ? 'dominux: no running service supervisor (start a session or install the systemd units: dominux subsystem install)'
      : `dominux: ${error?.message ?? String(error)}`,
  )
  return 1
}
const send_control = async (deps, request) => {
  if (typeof deps.control_request === 'function') {
    return normalize_response(await attempt(() => deps.control_request(request)), request)
  }
  const control = deps.control
  if (typeof control === 'function' || (control && typeof control.request === 'function')) {
    return normalize_response(await invoke_control(control, request), request)
  }
  const path = control_socket_of(deps)
  if (path === null) return Object.assign(new Error('no control socket'), { code: 'not-running' })
  const client = await connect_control(path, deps.control_options ?? {})
  if (client instanceof Error) return client
  try {
    return await client.request(request)
  } finally {
    await client.close()
  }
}
const entry_of = (name, deps) => {
  const res = resolved_of(name, deps)
  if (res === null) return null
  const decision = decide_manager(res.definition, { ...(deps.context ?? {}), mode: res.mode })
  return { res, definition: res.definition, manager: res.manager ?? decision.manager ?? null }
}
const forced_systemd = (flags) => flags.scope === 'system' || flags.system === true
const systemd_mutation = async (verb, definition, flags, deps) => {
  const scope = forced_systemd(flags) || definition.scope === 'system' ? 'system' : 'user'
  if (typeof deps.systemd_control === 'function') {
    const value = await attempt(() => deps.systemd_control(verb, definition.name, scope))
    if (value instanceof Error) {
      console.error(`dominux: ${definition.name}: ${value.message}`)
      return false
    }
    return value !== false
  }
  const options = {
    run: deps.run,
    root: deps.sys_root ?? deps.root,
    uid: deps.uid ?? deps.context?.uid,
    sudo: deps.sudo,
    scope,
    dryRun: flags.dryRun === true,
    print: deps.print ?? console.log,
  }
  const action = verb === 'start' ? start_unit : verb === 'stop' ? stop_unit : restart_unit
  const ok = await attempt(() => action(definition.name, options))
  if (ok instanceof Error) {
    console.error(`dominux: ${definition.name}: ${ok.message}`)
    return false
  }
  if (ok !== true) console.error(`dominux: ${definition.name}: systemctl ${verb} failed`)
  return ok === true
}
const dbus_mutation_route = async (verb, name, deps) => {
  const opened = await open_dbus_client(deps)
  try {
    return opened.client === null ? null : await dbus_mutate(opened.client, verb, name)
  } finally {
    await close_client(opened)
  }
}
const control_mutation = async (verb, name, deps) => {
  if (deps.control && typeof deps.control[verb] === 'function') {
    const value = await attempt(() => deps.control[verb](name))
    return normalize_response(value, { id: 1 })
  }
  const from_socket = await send_control(deps, { id: 1, op: verb, name })
  if (!(from_socket instanceof Error) || from_socket.code !== 'not-running') return from_socket
  const via_dbus = await dbus_mutation_route(verb, name, deps)
  if (via_dbus instanceof Error) return via_dbus
  return via_dbus !== null && via_dbus !== undefined ? { id: 1, ok: true, result: via_dbus } : from_socket
}
const mutate_one = async (verb, name, flags, deps, fail) => {
  const entry = entry_of(name, deps)
  if (entry === null) {
    fail(`dominux: unknown service unit ${name}`)
    return
  }
  const { definition, manager } = entry
  if (manager === 'host' || manager === 'in-server') {
    fail(`dominux: ${name}: not-managable (managed by ${manager})`)
    return
  }
  if (manager === 'systemd' || forced_systemd(flags)) {
    if (await systemd_mutation(verb, definition, flags, deps)) {
      flags.json === true ? print_json({ name, verb, manager: 'systemd' }) : console.log(`${verb}: ${name}`)
    } else fail('')
    return
  }
  const uid = deps.uid ?? deps.context?.uid ?? null
  if (definition.scope === 'system' && typeof uid === 'number' && uid !== 0) {
    fail(`dominux: ${name}: ${SYSTEM_HINT}`)
    return
  }
  const response = await control_mutation(verb, name, deps)
  if (response instanceof Error) {
    transport_failure(response)
    fail('')
    return
  }
  if (response.ok !== true) {
    fail(`dominux: ${name}: ${response.error?.message ?? response.error?.code ?? 'failed'}`)
    return
  }
  if (response.result === null || response.result === undefined) return
  flags.json === true ? print_json(response.result) : print_status([response.result])
}
const mutate_verb = async (verb, names, flags, deps) => {
  if (names.length === 0) {
    console.error(`dominux: subsystem ${verb} needs a service name`)
    return 1
  }
  let failed = false
  const fail = (message) => {
    if (message !== '') console.error(message)
    failed = true
  }
  for (const name of names) await mutate_one(verb, name, flags, deps, fail)
  return failed ? 1 : 0
}
const scope_flag = (flags) => (flags.scope === 'system' || flags.system === true ? 'system' : 'user')
const enable_choice = (
  definition,
) => (definition?.exec?.builtin !== undefined ? 'builtin' : definition?.prefer === 'bundle' ? 'bundle' : 'system')
const write_choices = async (deps, services, flags) => {
  const path = config_path_of(deps)
  if (flags.dryRun === true) {
    ;(deps.print ?? console.log)(`would: write ${path}`)
    return null
  }
  if (typeof deps.write_config === 'function') {
    const value = await attempt(() => deps.write_config(services))
    return value instanceof Error ? value : null
  }
  const written = await write_services_config(path, services)
  return written instanceof Error ? written : null
}
const systemd_route_call = async (verb, definition, scope, flags, deps) => {
  if (typeof deps.systemd_control === 'function') {
    const value = await attempt(() => deps.systemd_control(verb, definition.name, scope))
    return value instanceof Error ? false : value !== false
  }
  const options = {
    run: deps.run,
    root: deps.root,
    uid: deps.uid ?? deps.context?.uid,
    sudo: deps.sudo,
    scope,
    dryRun: flags.dryRun === true,
    print: deps.print ?? console.log,
  }
  return verb === 'enable' ? enable_unit(definition.name, options) : disable_unit(definition.name, options)
}
const systemd_route = async (verb, definition, context, flags, deps) => {
  const scope = scope_flag(flags) === 'system' ? 'system' : (definition.scope === 'system' ? 'system' : 'user')
  const decision = decide_manager(definition, context)
  const unit = `dominux-${definition.name}.service`
  const reachable = context.systemd_reachable_by_scope?.[scope] ?? context.systemd_reachable ?? false
  const should_call = decision.manager === 'systemd' || (reachable && has_unit(context.systemd_units, unit)) ||
    forced_systemd(flags)
  if (!should_call || deps.systemd_control === false) return true
  return systemd_route_call(verb, definition, scope, flags, deps)
}
const has_unit = (units, unit) => {
  if (units === null || units === undefined) return false
  if (typeof units.has === 'function') return units.has(unit)
  if (Array.isArray(units)) return units.includes(unit)
  return typeof units === 'object' && units[unit] === true
}
const enable_names = async (verb, names, deps, services, flags) => {
  const definitions = []
  let failed = false
  for (const name of names) {
    const raw = entries_of(deps).find((entry) => entry?.name === name)
    if (raw === undefined) {
      console.error(`dominux: unknown service unit ${name}`)
      failed = true
      continue
    }
    const normalized = resolve_service(raw, deps.context ?? {})
    if (!normalized.ok) {
      console.error(`dominux: ${name}: invalid definition`)
      failed = true
      continue
    }
    const current = services[name]
    services[name] = verb === 'disable'
      ? 'off'
      : current !== undefined && current !== 'off'
      ? current
      : enable_choice(normalized.definition)
    definitions.push(normalized.definition)
  }
  return { definitions, failed }
}
const enable_disable_verb = async (verb, names, flags, deps) => {
  if (names.length === 0) {
    console.error(`dominux: subsystem ${verb} needs a service name`)
    return 1
  }
  const config = deps.config ?? await read_services_config(config_path_of(deps))
  const services = { ...(config.services ?? {}) }
  const { definitions, failed: initial_failed } = await enable_names(verb, names, deps, services, flags)
  if (definitions.length === 0) return 1
  const written = await write_choices(deps, services, flags)
  if (written instanceof Error) {
    console.error(`dominux: could not write services config: ${written.message}`)
    return 1
  }
  const context = { ...(deps.context ?? {}), services }
  let failed = initial_failed
  for (const definition of definitions) {
    if (!await systemd_route(verb, definition, context, flags, deps)) {
      console.error(`dominux: ${definition.name}: systemctl ${verb} failed`)
      failed = true
    }
  }
  flags.json === true
    ? print_json({ verb, services })
    : console.log(`${verb}: ${definitions.map((definition) => definition.name).join(' ')}`)
  return failed ? 1 : 0
}
const definitions_of = (deps, only_enabled) =>
  resolved_rows(deps).rows.filter(({ res }) => (only_enabled ? res.enabled : true))
    .map(({ definition }) => definition)
const unit_options = (flags, deps) => {
  const pick = (key) => (deps[key] !== undefined ? deps[key] : flags[key])
  return {
    ...flags,
    run: pick('run'),
    root: pick('root'),
    sys_root: pick('sys_root'),
    uid: pick('uid') ?? deps.context?.uid,
    sudo: pick('sudo'),
    home: pick('home'),
    unit_dir: pick('unit_dir'),
    prefix: pick('prefix'),
    install_root: pick('install_root'),
    print: pick('print'),
    warn: pick('warn'),
    error: pick('error'),
  }
}
const install_verb = async (flags, deps) =>
  install_units({ ...unit_options(flags, deps), scope: scope_flag(flags), definitions: definitions_of(deps, true) })
const uninstall_verb = async (flags, deps) =>
  uninstall_units({ ...unit_options(flags, deps), scope: scope_flag(flags), definitions: definitions_of(deps, false) })
const doctor_verb = async (flags, deps) => {
  const { service_checks } = await import('../doctor.js')
  const rows = await service_checks(deps)
  if (flags.json === true) print_json(rows)
  else {
    for (const row of rows) {
      console.log(`  ${row.ok ? 'ok  ' : 'FAIL'}  ${row.name}  ${row.detail}`)
      if (!row.ok && row.hint) console.log(`        hint: ${row.hint}`)
    }
  }
  return rows.every((row) => row.ok) ? 0 : 1
}
export {
  control_socket_of,
  doctor_verb,
  enable_disable_verb,
  entry_of,
  install_verb,
  invoke_control,
  mutate_verb,
  normalize_response,
  uninstall_verb,
}
