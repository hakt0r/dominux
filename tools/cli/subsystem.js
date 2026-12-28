import { env, readFile } from 'rt:io'
import { CATALOG } from '../service/catalog/index.js'
import { resolve_service } from '../service/resolve.js'
import { read_services_config, merge_choices, profile_choices, services_config_path, write_services_config } from '../service/config.js'
import { probe_definitions as probe_systemd, enable_unit, disable_unit, journalctl_argv, start_unit, stop_unit, restart_unit } from '../service/systemd.js'
import { install_units, uninstall_units } from '../service/install.js'
import { decide_manager, unit_name as systemd_unit_name } from '../service/delegate.js'
import { current_identity, SYSTEM_HINT } from '../../src/service/privileges.js'
import { run as spawn, run_inherit } from './exec.js'
import { open_dbus_client, dbus_get_unit, dbus_list_units, dbus_mutate } from '../service/route.js'
import { probe_context } from '../session/probe.js'
import { flag_service_choices } from '../session/config.js'
import { DEFAULT_SESSION, read_profile } from '../session/profile.js'
import { CONFIG_DIR, RUNTIME_DIR, STATE_DIR } from './paths.js'
import { SOURCE_SHARE, read_lock } from './layout.js'
import { read_services, unit_record } from '../../src/service/state.js'
import { build_plan } from '../../src/service/plan.js'
import { connect_control } from '../../src/service/control.js'
import { tail as tail_file } from '../../src/service/log.js'
import { scope_roots, service_log_file } from '../../src/service/settings.js'

const COMPONENT_SERVICES = Object.freeze({
  dbus: 'dbus', sound: 'audio', portal: 'portal', secrets: 'secrets',
  wm: 'wm', launcher: 'launcher', notify: 'notify', sni: 'sni',
})

const the_error = (error) => error
const the_null = () => null

const entries_of = (deps) => (Array.isArray(deps.catalog) ? deps.catalog : CATALOG)

const state_units_of = (deps) => {
  const state = deps.state ?? null
  if (state === null || state === undefined) return {}
  if (typeof state === 'function') return state() ?? {}
  if (typeof state.units === 'object' && state.units !== null) return state.units
  return state
}

const has = (collection, value) => {
  if (collection === null || collection === undefined) return false
  if (typeof collection.has === 'function') return collection.has(value)
  if (Array.isArray(collection)) return collection.includes(value)
  if (typeof collection === 'object') return collection[value] === true
  return false
}

const live_system_bus = (raw, context) => raw?.name === 'dbus-system' &&
  (raw.sockets ?? []).some((socket) => typeof socket.path === 'string' && socket.path.startsWith('/') && has(context.live_sockets, socket.path))

const safe_context = (raw, context) => {
  if (!live_system_bus(raw, context) || context.services?.['dbus-system'] === 'off') return context
  return { ...context, services: { ...(context.services ?? {}), 'dbus-system': 'inherit' } }
}

const resolve_raw = (raw, context) => resolve_service(raw, safe_context(raw, context))

const resolved_rows = (deps) => {
  const rows = []
  const errors = []
  for (const raw of entries_of(deps)) {
    const res = resolve_raw(raw, deps.context ?? {})
    if (!res.ok) {
      errors.push(...(res.errors ?? []).map((item) => ({ ...item, name: raw?.name ?? null })))
      continue
    }
    rows.push({ raw, res, definition: res.definition, name: res.name })
  }
  return { rows, errors }
}

export const list_rows = (deps = {}) => {
  const { rows } = resolved_rows(deps)
  const units = state_units_of(deps)
  return rows.map(({ res }) => {
    const record = units[res.name] ?? null
    const active = record?.active ?? (res.mode === 'inherit' ? 'active' : 'inactive')
    return {
      name: res.name,
      description: res.definition.description,
      scope: res.definition.scope,
      kind: res.definition.kind,
      mode: res.mode,
      enabled: res.enabled,
      active,
      sub: record?.sub ?? (res.mode === 'inherit' ? 'running' : 'dead'),
      manager: record?.manager ?? res.manager ?? null,
      binary: res.binary ?? null,
      host: res.host ?? null,
      sockets: (res.definition.sockets ?? []).map((socket) => socket.name),
    }
  })
}

const catalog_record = (res) => unit_record(res.definition, {
  manager: res.manager ?? 'none',
  active: res.mode === 'inherit' ? 'active' : 'inactive',
  sub: res.mode === 'inherit' ? 'running' : 'dead',
})

const control_status = async (name, deps) => {
  const control = deps.control
  if (typeof control === 'function') return Promise.resolve().then(() => control(name)).catch(the_null)
  if (control && typeof control.status === 'function') return Promise.resolve().then(() => control.status(name)).catch(the_null)
  return null
}

const systemd_status = async (name, deps) => {
  const systemd = deps.systemd
  if (typeof systemd === 'function') return Promise.resolve().then(() => systemd(name)).catch(the_null)
  if (systemd && typeof systemd.status === 'function') return Promise.resolve().then(() => systemd.status(name)).catch(the_null)
  return null
}

const resolved_of = (name, deps) => {
  const raw = entries_of(deps).find((entry) => entry?.name === name)
  if (raw === undefined) return null
  const res = resolve_raw(raw, deps.context ?? {})
  return res.ok ? res : null
}

const with_resolution = (record, name, deps) => {
  if (record === null || record === undefined) return record
  const res = resolved_of(name, deps)
  if (res === null) return record
  return {
    ...record,
    mode: record.mode ?? res.mode,
    manager: record.manager ?? res.manager ?? null,
    scope: record.scope ?? res.definition.scope,
  }
}

const catalog_status = (name, deps) => {
  const res = resolved_of(name, deps)
  if (res === null) return null
  const record = catalog_record(res)
  return { ...record, mode: res.mode }
}

const status_of = async (name, deps, dbus = null) => {
  const via_dbus = await dbus_get_unit(dbus, name)
  if (via_dbus !== null && via_dbus !== undefined && !(via_dbus instanceof Error)) {
    return { ok: true, record: with_resolution(via_dbus, name, deps), source: 'dbus' }
  }
  const control = await control_status(name, deps)
  if (control !== null && control !== undefined) return { ok: true, record: with_resolution(control, name, deps), source: 'control' }
  const systemd = await systemd_status(name, deps)
  if (systemd !== null && systemd !== undefined) return { ok: true, record: with_resolution(systemd, name, deps), source: 'systemd' }
  const state = state_units_of(deps)[name]
  if (state !== undefined && state !== null) return { ok: true, record: with_resolution(state, name, deps), source: 'state' }
  const catalog = catalog_status(name, deps)
  if (catalog !== null) return { ok: true, record: catalog, source: 'catalog' }
  return { ok: false, unknown: true, name }
}

const enabled_names = (deps) => {
  const rows = resolved_rows(deps).rows.filter(({ res }) => res.enabled).map(({ name }) => name)
  const state_names = Object.keys(state_units_of(deps))
  return [...new Set([...rows, ...state_names])]
}

export const status_entries = async (names, deps = {}) => {
  const opened = await open_dbus_client(deps)
  const targets = names.length > 0 ? [...names] : enabled_names(deps)
  try {
    if (names.length === 0 && opened.client !== null) {
      const listed = await dbus_list_units(opened.client)
      if (Array.isArray(listed)) {
        for (const name of listed) if (!targets.includes(name)) targets.push(name)
      }
    }
    const records = []
    const unknown = []
    for (const name of targets) {
      const found = await status_of(name, deps, opened.client)
      if (found.ok) records.push(found.record)
      else unknown.push(name)
    }
    return { records, unknown }
  } finally {
    if (opened.owned && opened.client !== null && typeof opened.client.close === 'function') {
      await Promise.resolve().then(() => opened.client.close()).catch(the_error)
    }
  }
}

const unit_summary = (name, plan) => {
  const unit = plan.units[name]
  return {
    name,
    description: unit.definition.description,
    scope: unit.definition.scope,
    kind: unit.definition.kind,
    mode: unit.mode ?? null,
    manager: unit.manager ?? null,
    enabled: unit.enabled !== false,
    requires: unit.deps?.requires ?? [],
    wants: unit.deps?.wants ?? [],
    after: unit.deps?.after ?? [],
    before: unit.deps?.before ?? [],
    sockets: (unit.definition.sockets ?? []).map((socket) => ({
      name: socket.name, path: socket.path, mode: socket.mode, activation: socket.activation,
    })),
  }
}

export const plan_entries = (deps = {}) => {
  const { rows, errors } = resolved_rows(deps)
  if (errors.length > 0) return { ok: false, errors }
  const units = rows
    .filter(({ res }) => res.enabled && res.mode !== 'disabled' && res.mode !== 'missing')
    .map(({ res }) => ({ ...res, definition: res.definition }))
  const plan = build_plan(units, { known: entries_of(deps) })
  if (!plan.ok) return { ok: false, errors: plan.errors }
  return { ok: true, order: plan.order, units: plan.order.map((name) => unit_summary(name, plan)), errors: [] }
}

const real_runtime = async () => {
  if (env('DOMINUX_RUNTIME_DIR')) return env('DOMINUX_RUNTIME_DIR')
  const lock = await read_lock(STATE_DIR).catch(the_null)
  if (lock !== null && typeof lock.session === 'string' && lock.display !== undefined) {
    return `${STATE_DIR}/runtime/${lock.session}-${lock.display}`
  }
  return null
}

const config_path_of = (deps) => deps.config_path ?? services_config_path(deps.config_dir ?? CONFIG_DIR)

const real_context = async ({ profile_name, profile, overrides, runtime }, deps = {}) => {
  const context = await probe_context({
    share: SOURCE_SHARE,
    runtime: RUNTIME_DIR,
    session_runtime: runtime ?? RUNTIME_DIR,
    nested: env('DOMINUX_NESTED') === '1',
    prefer: null,
  })
  const enabled = new Set()
  for (const raw of CATALOG) {
    if ((raw.enabledBy ?? []).includes(profile_name)) enabled.add(raw.name)
    if (raw.name === 'server') enabled.add('server')
  }
  for (const id of profile?.components ?? []) {
    const name = COMPONENT_SERVICES[id]
    if (name !== undefined) enabled.add(name)
  }
  const managed_by = deps.managed_by ?? env('DOMINUX_MANAGED_BY') ?? 'auto'
  const identity = deps.uid === undefined ? await current_identity() : { uid: deps.uid }
  const probe_entries = CATALOG.filter((entry) => enabled.has(entry.name) || (overrides?.[entry.name] !== undefined && overrides[entry.name] !== 'off'))
  const systemd_probe = deps.systemd_probe === false || managed_by === 'session'
    ? {}
    : await probe_systemd(probe_entries, { run: deps.run, root: deps.root, home: deps.home, uid: deps.uid, sudo: deps.sudo }).catch(the_null)
  return {
    ...context, ...(systemd_probe ?? {}), managed_by, uid: identity.uid,
    profile: profile_name, services: overrides, enabled, wayland: env('DOMINUX_WAYLAND') === '1',
  }
}

const mapped_services = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([key, raw]) => [key, raw === 'external' ? 'system' : raw]))
}

export const prepare_deps = async (deps = {}, flags = {}) => {
  const config_path = config_path_of(deps)
  const flag_choices = flag_service_choices(deps.flags ?? flags)
  if (flag_choices instanceof Error) return flag_choices
  if (deps.context !== undefined && deps.catalog !== undefined) {
    const merged = merge_choices(mapped_services(deps.context.services), flag_choices)
    const context = Object.keys(merged).length > 0 ? { ...deps.context, services: merged } : deps.context
    return { ...deps, config_path, context }
  }
  const catalog = deps.catalog ?? CATALOG
  const profile_name = deps.profile_name ?? env('DOMINUX_SESSION') ?? DEFAULT_SESSION
  const profile = deps.profile ?? await read_profile(CONFIG_DIR, profile_name).catch(the_null)
  const config = deps.config ?? await read_services_config(config_path)
  const base_overrides = deps.overrides ?? merge_choices(config.services, mapped_services(profile?.services))
  const overrides = merge_choices(mapped_services(base_overrides), flag_choices)
  const runtime = deps.runtime !== undefined ? deps.runtime : await real_runtime()
  const context = deps.context ?? await real_context({ profile_name, profile, overrides, runtime }, deps)
  const state = deps.state ?? (runtime === null ? { units: {} } : await read_services(`${runtime}/services.json`) ?? { units: {} })
  return { ...deps, catalog, context, state, profile_name, runtime, config, config_path }
}

const print_json = (value) => console.log(JSON.stringify(value, null, 2))

const print_list = (rows) => {
  for (const row of rows) {
    console.log(`${row.name.padEnd(14)} ${row.mode.padEnd(8)} ${row.enabled ? 'on ' : 'off'} ${row.active.padEnd(10)} ${String(row.manager ?? '-').padEnd(8)} ${row.scope}`)
  }
}

const print_status = (records) => {
  for (const record of records) {
    console.log(`${record.name.padEnd(14)} ${String(record.active).padEnd(10)} ${String(record.sub).padEnd(8)} pid=${record.pid ?? '-'} manager=${record.manager ?? '-'} mode=${record.mode ?? '-'} ${record.lastError ?? ''}`.trimEnd())
  }
}

const print_plan = (result) => {
  console.log(`order: ${result.order.join(' ')}`)
  for (const unit of result.units) {
    const deps = [...unit.requires, ...unit.wants, ...unit.after].join(',') || '-'
    const sockets = unit.sockets.map((socket) => socket.path).join(',') || '-'
    console.log(`${unit.name.padEnd(14)} ${String(unit.mode).padEnd(8)} ${String(unit.manager ?? '-').padEnd(8)} deps=${deps} sockets=${sockets}`)
  }
}

const show_errors = (errors) => {
  for (const error of errors ?? []) console.error(`dominux: ${error.field ?? error.name ?? 'plan'}: ${error.message}`)
}

const list_verb = (flags, deps) => {
  const rows = list_rows(deps)
  if (flags.json === true) print_json(rows)
  else print_list(rows)
  return 0
}

const status_verb = async (names, flags, deps) => {
  const result = await status_entries(names, deps)
  if (flags.json === true) print_json(result.records)
  else print_status(result.records)
  for (const name of result.unknown) console.error(`dominux: unknown service unit ${name}`)
  return result.unknown.length > 0 ? 1 : 0
}

const plan_verb = (flags, deps) => {
  const result = plan_entries(deps)
  if (!result.ok) {
    show_errors(result.errors)
    return 2
  }
  if (flags.json === true) print_json({ ok: true, order: result.order, units: result.units })
  else print_plan(result)
  return 0
}


const transport_failure = (error) => {
  if (error?.code === 'not-running') {
    console.error('dominux: no running service supervisor (start a session or install the systemd units: dominux subsystem install)')
  } else {
    console.error(`dominux: ${error?.message ?? String(error)}`)
  }
  return 1
}

const control_socket_of = (deps) => {
  if (typeof deps.control_socket === 'string') return deps.control_socket
  if (typeof deps.control_path === 'string') return deps.control_path
  if (typeof deps.runtime === 'string' && deps.runtime !== '') return `${deps.runtime}/service.sock`
  return null
}

const normalize_response = (value, request) => {
  if (value instanceof Error) return value
  if (value !== null && typeof value === 'object' && typeof value.ok === 'boolean') return value
  return { id: request?.id ?? 1, ok: true, result: value }
}

const send_control = async (deps, request) => {
  if (typeof deps.control_request === 'function') {
    const value = await Promise.resolve().then(() => deps.control_request(request)).catch(the_error)
    return normalize_response(value, request)
  }
  const control = deps.control
  if (typeof control === 'function') {
    const value = await Promise.resolve().then(() => control(request)).catch(the_error)
    return normalize_response(value, request)
  }
  if (control && typeof control.request === 'function') {
    const value = await Promise.resolve().then(() => control.request(request)).catch(the_error)
    return normalize_response(value, request)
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
  const scope = forced_systemd(flags) ? 'system' : (definition.scope === 'system' ? 'system' : 'user')
  if (typeof deps.systemd_control === 'function') {
    const value = await Promise.resolve().then(() => deps.systemd_control(verb, definition.name, scope)).catch(the_error)
    if (value instanceof Error) {
      console.error(`dominux: ${definition.name}: ${value.message}`)
      return false
    }
    return value !== false
  }
  const options = {
    run: deps.run, root: deps.sys_root ?? deps.root, uid: deps.uid ?? deps.context?.uid,
    sudo: deps.sudo, scope, dryRun: flags.dryRun === true, print: deps.print ?? console.log,
  }
  const action = verb === 'start' ? start_unit : verb === 'stop' ? stop_unit : restart_unit
  const ok = await Promise.resolve().then(() => action(definition.name, options)).catch(the_error)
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
    if (opened.client === null) return null
    return await dbus_mutate(opened.client, verb, name)
  } finally {
    if (opened.owned && opened.client !== null && typeof opened.client.close === 'function') {
      await Promise.resolve().then(() => opened.client.close()).catch(the_error)
    }
  }
}

const control_mutation = async (verb, name, deps) => {
  if (deps.control && typeof deps.control[verb] === 'function') {
    const value = await Promise.resolve().then(() => deps.control[verb](name)).catch(the_error)
    return normalize_response(value, { id: 1 })
  }
  const from_socket = await send_control(deps, { id: 1, op: verb, name })
  if (!(from_socket instanceof Error) || from_socket.code !== 'not-running') return from_socket
  const via_dbus = await dbus_mutation_route(verb, name, deps)
  if (via_dbus instanceof Error) return via_dbus
  if (via_dbus !== null && via_dbus !== undefined) return { id: 1, ok: true, result: via_dbus }
  return from_socket
}

const mutate_verb = async (verb, names, flags, deps) => {
  if (names.length === 0) {
    console.error(`dominux: subsystem ${verb} needs a service name`)
    return 1
  }
  let failed = false
  for (const name of names) {
    const entry = entry_of(name, deps)
    if (entry === null) {
      console.error(`dominux: unknown service unit ${name}`)
      failed = true
      continue
    }
    const { definition, manager } = entry
    if (manager === 'host' || manager === 'in-server') {
      console.error(`dominux: ${name}: not-managable (managed by ${manager})`)
      failed = true
      continue
    }
    if (manager === 'systemd' || forced_systemd(flags)) {
      const ok = await systemd_mutation(verb, definition, flags, deps)
      if (!ok) failed = true
      else if (flags.json === true) print_json({ name, verb, manager: 'systemd' })
      else console.log(`${verb}: ${name}`)
      continue
    }
    const uid = deps.uid ?? deps.context?.uid ?? null
    if (definition.scope === 'system' && typeof uid === 'number' && uid !== 0) {
      console.error(`dominux: ${name}: ${SYSTEM_HINT}`)
      failed = true
      continue
    }
    const response = await control_mutation(verb, name, deps)
    if (response instanceof Error) {
      transport_failure(response)
      failed = true
      continue
    }
    if (response.ok !== true) {
      console.error(`dominux: ${name}: ${response.error?.message ?? response.error?.code ?? 'failed'}`)
      failed = true
      continue
    }
    if (response.result === null || response.result === undefined) continue
    if (flags.json === true) print_json(response.result)
    else print_status([response.result])
  }
  return failed ? 1 : 0
}

const log_path_of = (name, deps) => {
  if (typeof deps.log_path === 'string') return deps.log_path
  if (typeof deps.log_file === 'function') return deps.log_file(name)
  if (typeof deps.log_file === 'string') return deps.log_file
  const scope = deps.scope ?? 'session'
  const runtime = typeof deps.runtime === 'string' ? deps.runtime : null
  const inferred = runtime !== null ? runtime.slice(runtime.lastIndexOf('/') + 1) : null
  const session_id = deps.session_id ?? deps.state?.session ?? inferred ?? deps.profile_name ?? 'default'
  const roots = deps.roots ?? scope_roots({
    scope,
    session_id,
    home: deps.home,
    state: deps.state_dir,
    xdg_state_home: deps.xdg_state_home,
    xdg_runtime_dir: deps.xdg_runtime_dir,
    uid: deps.uid,
  })
  return service_log_file({ name }, roots)
}

const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const follow_log = async (path, deps) => {
  const signal = deps.signal ?? null
  let offset = (await readFile(path).then((bytes) => bytes.length, () => 0))
  while (signal === null || signal.aborted !== true) {
    await sleep_ms(deps.follow_interval_ms ?? 250)
    if (signal !== null && signal.aborted === true) return 0
    const bytes = await readFile(path).catch(the_null)
    if (bytes === null) continue
    if (bytes.length < offset) offset = 0
    if (bytes.length > offset) {
      const added = bytes.subarray(offset)
      offset = bytes.length
      const text = new TextDecoder().decode(added)
      if (text !== '') console.log(text.endsWith('\n') ? text.slice(0, -1) : text)
    }
  }
  return 0
}

const print_journal_result = (result) => {
  if (result === null || result === undefined) return 0
  if (result instanceof Error) {
    console.error(`dominux: journalctl failed: ${result.message}`)
    return 1
  }
  if (typeof result === 'string') {
    if (result !== '') console.log(result.replace(/\n$/, ''))
    return 0
  }
  const text = result.stdout ?? result.text ?? ''
  if (text !== '') console.log(String(text).replace(/\n$/, ''))
  if (result.success === false || (Number.isInteger(result.code) && result.code !== 0)) {
    const detail = String(result.stderr ?? '').trim()
    if (detail !== '') console.error(`dominux: ${detail}`)
    return 1
  }
  return 0
}

const journal_log_verb = async (name, definition, lines, flags, deps) => {
  const scope = definition.scope === 'system' ? 'system' : 'user'
  const follow = flags.f === true || flags.follow === true
  const unit = systemd_unit_name(name)
  const args = ['-u', unit, '-n', String(lines)]
  if (follow) args.push('-f')
  const argv = journalctl_argv(scope, args, {
    root: deps.sys_root ?? deps.root, uid: deps.uid ?? deps.context?.uid, sudo: deps.sudo,
  })
  if (flags.dryRun === true) {
    ;(deps.print ?? console.log)(`would: ${argv.join(' ')}`)
    return 0
  }
  if (typeof deps.journalctl === 'function') {
    const value = await Promise.resolve()
      .then(() => deps.journalctl(argv, { name, scope, lines, follow }))
      .catch(the_error)
    if (flags.json === true) {
      if (value instanceof Error) {
        console.error(`dominux: ${name}: ${value.message}`)
        return 1
      }
      print_json({ name, manager: 'systemd', unit, argv, result: value })
      return 0
    }
    return print_journal_result(value)
  }
  if (follow) {
    const runner = deps.run_inherit ?? run_inherit
    const result = await Promise.resolve().then(() => runner(argv)).catch(the_error)
    if (result instanceof Error) {
      console.error(`dominux: ${name}: ${result.message}`)
      return 1
    }
    return result?.success === false ? 1 : 0
  }
  const runner = deps.run ?? spawn
  const result = await Promise.resolve()
    .then(() => runner(argv, { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }))
    .catch(the_error)
  return print_journal_result(result)
}

const log_verb = async (names, flags, deps) => {
  const name = names[0]
  if (name === undefined) {
    console.error('dominux: subsystem log needs a service name')
    return 1
  }
  const parsed = Number.parseInt(String(flags.n ?? ''), 10)
  const lines = Number.isFinite(parsed) && parsed > 0 ? parsed : 20
  const entry = entry_of(name, deps)
  const manager = entry?.manager ?? null
  if (manager === 'systemd') return journal_log_verb(name, entry.definition, lines, flags, deps)
  if (manager === 'host' || manager === 'in-server') {
    console.error(`dominux: ${name}: not-managable (managed by ${manager})`)
    return 1
  }
  let path = null
  const control = deps.control
  let result = null
  const has_control_log = control && (typeof control.log === 'function' || typeof control.request === 'function' || typeof control === 'function')
  if (has_control_log) {
    const request = { id: 1, op: 'log', name, lines }
    const raw = typeof control.log === 'function'
      ? await Promise.resolve().then(() => control.log(name, { lines })).catch(the_error)
      : await Promise.resolve().then(() => (typeof control === 'function' ? control(request) : control.request(request))).catch(the_error)
    const response = normalize_response(raw, request)
    if (response instanceof Error) {
      console.error(`dominux: ${name}: ${response.message}`)
      return 1
    }
    if (response.ok !== true) {
      console.error(`dominux: ${name}: ${response.error?.message ?? response.error?.code ?? 'failed'}`)
      return 1
    }
    const value = response.result
    if (typeof value === 'string') result = { lines: value.split('\n'), path: null, text: value }
    else result = { lines: value?.lines ?? [], path: value?.path ?? null, text: value?.text ?? null }
  } else {
    const socket = control_socket_of(deps)
    if (socket !== null) {
      const client = await connect_control(socket, deps.control_options ?? {})
      if (!(client instanceof Error)) {
        try {
          const response = await client.request({ id: 1, op: 'log', name, lines }, { timeout_ms: 5000 })
          if (!(response instanceof Error) && response.ok === true) result = response.result
          else if (!(response instanceof Error) && response.error?.code === 'unknown-unit') {
            console.error(`dominux: ${name}: ${response.error.message}`)
            return 1
          }
        } finally {
          await client.close()
        }
      } else if (client.code !== 'not-running') {
        console.error(`dominux: ${client.message}`)
        return 1
      }
    }
  }
  if (result === null) {
    path = log_path_of(name, deps)
    const text = await Promise.resolve().then(() => (deps.tail ?? tail_file)(path, lines)).catch(the_null)
    if (text === null || text === undefined) {
      console.error(`dominux: no log for ${name} at ${path}`)
      return 1
    }
    if (flags.json === true) print_json({ name, path, text, lines: text.split('\n') })
    else console.log(text.endsWith('\n') ? text.slice(0, -1) : text)
  } else {
    path = result.path ?? log_path_of(name, deps)
    if (flags.json === true) print_json(result)
    else if (typeof result.text === 'string' && result.text !== '') console.log(result.text.endsWith('\n') ? result.text.slice(0, -1) : result.text)
    else if (Array.isArray(result.lines) && result.lines.length > 0) console.log(result.lines.join('\n'))
  }
  if (flags.f === true || flags.follow === true) return follow_log(path, deps)
  return 0
}

const scope_flag = (flags) => (flags.scope === 'system' || flags.system === true ? 'system' : 'user')

const enable_choice = (definition) => {
  if (definition?.exec?.builtin !== undefined) return 'builtin'
  return definition?.prefer === 'bundle' ? 'bundle' : 'system'
}

const write_choices = async (deps, services, flags) => {
  const path = config_path_of(deps)
  if (flags.dryRun === true) {
    ;(deps.print ?? console.log)(`would: write ${path}`)
    return null
  }
  if (typeof deps.write_config === 'function') {
    const value = await Promise.resolve().then(() => deps.write_config(services)).catch(the_error)
    return value instanceof Error ? value : null
  }
  const written = await write_services_config(path, services)
  return written instanceof Error ? written : null
}

const systemd_route = async (verb, definition, context, flags, deps) => {
  const scope = scope_flag(flags) === 'system' ? 'system' : ((definition.scope === 'system') ? 'system' : 'user')
  const decision = decide_manager(definition, context)
  const unit = `dominux-${definition.name}.service`
  const reachable = context.systemd_reachable_by_scope?.[scope] ?? context.systemd_reachable ?? false
  const loaded = has(context.systemd_units, unit)
  const forced = flags.scope === 'system' || flags.system === true
  const should_call = decision.manager === 'systemd' || (reachable && loaded) || forced
  if (!should_call || deps.systemd_control === false) return true
  const options = {
    run: deps.run, root: deps.root, uid: deps.uid ?? deps.context?.uid, sudo: deps.sudo, scope,
    dryRun: flags.dryRun === true, print: deps.print ?? console.log,
  }
  if (typeof deps.systemd_control === 'function') {
    const value = await Promise.resolve().then(() => deps.systemd_control(verb, definition.name, scope)).catch(the_error)
    return value instanceof Error ? false : value !== false
  }
  return verb === 'enable' ? enable_unit(definition.name, options) : disable_unit(definition.name, options)
}

const enable_disable_verb = async (verb, names, flags, deps) => {
  if (names.length === 0) {
    console.error(`dominux: subsystem ${verb} needs a service name`)
    return 1
  }
  const config = deps.config ?? await read_services_config(config_path_of(deps))
  const services = { ...(config.services ?? {}) }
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
    if (verb === 'disable') services[name] = 'off'
    else services[name] = current !== undefined && current !== 'off' ? current : enable_choice(normalized.definition)
    definitions.push(normalized.definition)
  }
  if (definitions.length === 0) return 1
  const written = await write_choices(deps, services, flags)
  if (written instanceof Error) {
    console.error(`dominux: could not write services config: ${written.message}`)
    return 1
  }
  const context = { ...(deps.context ?? {}), services }
  for (const definition of definitions) {
    if (!await systemd_route(verb, definition, context, flags, deps)) {
      console.error(`dominux: ${definition.name}: systemctl ${verb} failed`)
      failed = true
    }
  }
  if (flags.json === true) print_json({ verb, services })
  else console.log(`${verb}: ${definitions.map((definition) => definition.name).join(' ')}`)
  return failed ? 1 : 0
}

const definitions_of = (deps, only_enabled) => {
  const rows = resolved_rows(deps).rows
  return rows
    .filter(({ res }) => (only_enabled ? res.enabled : true))
    .map(({ definition }) => definition)
}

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

const install_verb = async (flags, deps) => install_units({
  ...unit_options(flags, deps),
  scope: scope_flag(flags),
  definitions: definitions_of(deps, true),
})

const uninstall_verb = async (flags, deps) => uninstall_units({
  ...unit_options(flags, deps),
  scope: scope_flag(flags),
  definitions: definitions_of(deps, false),
})

const doctor_verb = async (flags, deps) => {
  const { service_checks } = await import('./doctor.js')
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

const VERBS = Object.freeze({
  list: (names, flags, deps) => list_verb(flags, deps),
  status: (names, flags, deps) => status_verb(names, flags, deps),
  plan: (names, flags, deps) => plan_verb(flags, deps),
  start: (names, flags, deps) => mutate_verb('start', names, flags, deps),
  stop: (names, flags, deps) => mutate_verb('stop', names, flags, deps),
  restart: (names, flags, deps) => mutate_verb('restart', names, flags, deps),
  log: (names, flags, deps) => log_verb(names, flags, deps),
  enable: (names, flags, deps) => enable_disable_verb('enable', names, flags, deps),
  disable: (names, flags, deps) => enable_disable_verb('disable', names, flags, deps),
  install: (names, flags, deps) => install_verb(flags, deps),
  uninstall: (names, flags, deps) => uninstall_verb(flags, deps),
  doctor: (names, flags, deps) => doctor_verb(flags, deps),
})

export const run = async (argv = [], flags = {}, deps = {}) => {
  const positional = argv.filter((arg) => !String(arg).startsWith('-'))
  const [verb = 'list', ...names] = positional
  const action = VERBS[verb]
  if (action === undefined) {
    console.error(`dominux: unknown subsystem verb ${verb}`)
    console.error('usage: dominux subsystem [list|status|plan|start|stop|restart|log|enable|disable|install|uninstall|doctor] [--json]')
    return 2
  }
  const prepared = await prepare_deps(deps, flags).catch(the_error)
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  return action(names, flags, prepared)
}
