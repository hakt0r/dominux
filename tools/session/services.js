import { env, readFile } from 'rt:io'
import { BY_NAME, CATALOG } from '../service/catalog/index.js'
import { helper_definitions, resolve_service } from '../service/resolve.js'
import { argv_for_exec } from '../service/exec.js'
import { managed_by_of } from '../service/delegate.js'
import { probe_definitions as probe_systemd } from '../service/systemd.js'
import { merge_choices, read_services_config, services_config_path } from '../service/config.js'
import { flag_service_choices } from './config.js'
import { normalize } from '../../src/service/definition.js'
import { build_plan } from '../../src/service/plan.js'
import { as_empty_object, attempt, the_null } from '../../src/async.js'
const COMPONENT_SERVICES = Object.freeze({
  dbus: 'dbus',
  sound: 'audio',
  portal: 'portal',
  secrets: 'secrets',
  wm: 'wm',
  launcher: 'launcher',
  notify: 'notify',
  sni: 'sni',
})
const PROFILE_DRIVEN = new Set(['wm', 'launcher', 'bar', 'server'])
const SKIP_BY_DEFAULT = new Set(['portal'])
const SYSTEM_UNTIL_BUILTIN_LANDS = new Set(['audio'])
const mapped_services = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([key, raw]) => [key, raw === 'external' ? 'system' : raw]))
}
const parse_json = (text) => attempt(() => JSON.parse(text))
const service_table = (parsed) =>
  parsed.services !== undefined && typeof parsed.services === 'object' ? parsed.services : parsed
const file_choices = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await parse_json(text)
  if (parsed instanceof Error || parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  return mapped_services(service_table(parsed))
}
export const load_session_overrides = async (config_dir, profile, flags = null) => {
  const path = services_config_path(config_dir)
  const read = await read_services_config(path)
  const flag_choices = flag_service_choices(flags ?? {})
  if (flag_choices instanceof Error) return flag_choices
  const fromFile = await file_choices(path)
  return merge_choices(read.services, fromFile, mapped_services(profile?.services), flag_choices)
}
const base_service_names = (profile, server) => {
  const names = new Set()
  if (server !== null) names.add('server')
  for (const id of profile.components) {
    const name = COMPONENT_SERVICES[id]
    if (name !== undefined) names.add(name)
  }
  return names
}
const apply_profile_flags = (names, { wm_command, resident, bar_command, wayland }) => {
  if (wm_command === null) names.delete('wm')
  if (resident === null || wm_command === null) names.delete('launcher')
  if (bar_command === null) names.delete('bar')
  else names.add('bar')
  if (wayland?.active === true) names.add('wayland')
  return names
}
const apply_choice_rules = (names, choices) => {
  for (const [name, choice] of Object.entries(choices)) {
    if (choice === 'off' || choice === false) names.delete(name)
    else if (BY_NAME[name]?.scope === 'session') names.add(name)
  }
  for (const name of SKIP_BY_DEFAULT) {
    if (choices[name] === undefined) names.delete(name)
  }
  return names
}
const candidate_names = ({ profile, wm_command, resident, bar_command, server, wayland, services }) => {
  const names = base_service_names(profile, server)
  apply_profile_flags(names, { wm_command, resident, bar_command, wayland })
  return apply_choice_rules(names, services ?? profile.services ?? {})
}
const normalize_raw = (raw) => normalize(raw).definition ?? null
const app_unit = (command, index, base) => {
  const raw = {
    ...base,
    name: `app-${index + 1}`,
    description: String(command),
    exec: { binary: '/bin/sh', args: ['-c', String(command)] },
    after: ['wm'],
    enabledBy: [],
  }
  const definition = normalize_raw(raw)
  if (definition === null) return null
  return {
    name: definition.name,
    definition,
    mode: 'system',
    enabled: true,
    binary: '/bin/sh',
    exec: definition.exec,
    host: null,
    manager: 'session',
    reason: null,
    shell: String(command),
  }
}
const app_units = (profile, known) => {
  const base = BY_NAME.apps
  if (base === undefined || !Array.isArray(profile.apps)) return []
  const units = []
  for (const [index, command] of profile.apps.entries()) {
    const unit = app_unit(command, index, base)
    if (unit === null) continue
    units.push(unit)
    known.push(unit.definition)
  }
  return units
}
const profile_unit = (resolved, overrides) => {
  const unit = { ...resolved, definition: resolved.definition, ...overrides }
  if (resolved.reason === 'missing' && PROFILE_DRIVEN.has(resolved.name)) {
    return { ...unit, mode: 'system', enabled: true, manager: 'session', reason: null }
  }
  return unit
}
const live_dbussystem_socket = (raw, context) =>
  raw?.name === 'dbus-system' &&
  (raw.sockets ?? []).some((socket) =>
    typeof socket.path === 'string' && socket.path.startsWith('/') &&
    (typeof context.live_sockets?.has === 'function'
      ? context.live_sockets.has(socket.path)
      : (context.live_sockets ?? []).includes(socket.path))
  )
const safe_context = (raw, context) => {
  if (!live_dbussystem_socket(raw, context) || context.services?.['dbus-system'] === 'off') return context
  return { ...context, services: { ...(context.services ?? {}), 'dbus-system': 'inherit' } }
}
const definition_for = (name, context) =>
  SYSTEM_UNTIL_BUILTIN_LANDS.has(name) && context.services?.[name] === undefined
    ? { ...BY_NAME[name], prefer: 'system' }
    : BY_NAME[name]
const helper_units = async (resolved, context, known) => {
  const helpers = helper_definitions(resolved.definition, resolved, context)
  const extra = []
  for (const helper_raw of helpers) {
    const definition = normalize_raw(helper_raw)
    if (definition === null) continue
    known.push(definition)
    extra.push({
      name: definition.name,
      definition,
      mode: 'system',
      enabled: true,
      binary: definition.exec.binary,
      exec: definition.exec,
      host: null,
      manager: 'session',
      reason: null,
      argv: await argv_for_exec(definition.exec),
    })
  }
  return extra
}
const resolved_unit = async (name, context, known) => {
  const raw = BY_NAME[name]
  if (raw === undefined) return []
  const resolved = resolve_service(definition_for(name, context), safe_context(raw, context))
  if (!resolved.ok) return [{ error: resolved.errors?.[0]?.message ?? `invalid definition ${name}` }]
  if (resolved.mode === 'disabled') return []
  if (resolved.mode === 'missing' && !PROFILE_DRIVEN.has(name)) return []
  const unit = profile_unit(resolved, {})
  if (unit.mode === 'inherit' || unit.mode === 'builtin' || unit.mode === 'system' || unit.mode === 'bundle') {
    unit.argv = unit.mode === 'inherit' ? null : await argv_for_exec(resolved.exec)
  }
  return [unit, ...await helper_units(resolved, context, known)]
}
const server_unit = (unit, { server_argv, external_server }) => {
  if (unit === undefined) return null
  if (external_server === true) {
    return { ...unit, manager: 'host', mode: 'inherit', argv: null, exec: null, host: 'attach' }
  }
  if (server_argv === null) return null
  return {
    ...unit,
    manager: 'session',
    mode: 'builtin',
    argv: server_argv,
    exec: { binary: server_argv[0], args: server_argv.slice(1) },
  }
}
const shell_unit = (unit, shell, active) =>
  unit === undefined || !active ? null : { ...unit, shell, manager: 'session' }
const bar_unit = (unit, bar_command) => {
  if (unit === undefined) {
    return bar_command === null ? null : {
      name: 'bar',
      definition: normalize_raw(BY_NAME.bar),
      mode: 'system',
      enabled: true,
      manager: 'session',
      exec: { binary: bar_command[0], args: bar_command.slice(1) },
      argv: bar_command,
    }
  }
  if (bar_command === null) return null
  return {
    ...unit,
    manager: 'session',
    argv: bar_command,
    exec: { binary: bar_command[0], args: bar_command.slice(1) },
  }
}
const apply_profile_exec = async (
  { units, wm_command, resident, bar_command, server_argv, external_server },
) => {
  const by_name = new Map(units.map((unit) => [unit.name, unit]))
  const ensure = (name, make) => {
    const unit = make(by_name.get(name))
    if (unit === null) by_name.delete(name)
    else by_name.set(name, unit)
  }
  ensure('server', (unit) => server_unit(unit, { server_argv, external_server }))
  ensure('wm', (unit) => shell_unit(unit, wm_command, wm_command !== null))
  ensure('launcher', (unit) => shell_unit(unit, resident, resident !== null && wm_command !== null))
  ensure('bar', (unit) => bar_unit(unit, bar_command))
  return units.map((unit) => by_name.get(unit.name)).filter(Boolean)
}
const catalog_index = new Map(CATALOG.map((entry, index) => [entry.name, index]))
const rank_of = (unit) => {
  if (catalog_index.has(unit.name)) return catalog_index.get(unit.name)
  const anchor = (unit.definition?.after ?? []).find((dep) => catalog_index.has(dep))
  return anchor === undefined ? CATALOG.length + 1 : catalog_index.get(anchor) + 0.1
}
const sorted_units = (units) => [...units].sort((left, right) => rank_of(left) - rank_of(right))
const probe_systemd_context = async (prepared, names, managed_by, context) => {
  if (managed_by === 'session' || context.systemd_probe === false) return {}
  const probe_entries = [...names].map((name) => BY_NAME[name]).filter((entry) => entry !== undefined)
  return probe_systemd(probe_entries, { run: prepared.systemd_run, uid: context.uid, root: prepared.root })
    .catch(as_empty_object)
}
const collect_units = async (names, resolve_context, known) => {
  const units = []
  const errors = []
  for (const name of names) {
    const produced = await resolved_unit(name, resolve_context, known)
    for (const item of produced) {
      if (item.error !== undefined) errors.push({ field: name, message: item.error })
      else units.push(item)
    }
  }
  return { units, errors }
}
export const build_session_services = async (prepared) => {
  const {
    profile,
    context,
    runtime,
    wayland,
    wm_command,
    resident,
    bar_command,
    server_argv,
    external_server,
    overrides,
  } = prepared
  const names = candidate_names({
    profile,
    wm_command,
    resident,
    bar_command,
    server: server_argv ?? (external_server === true ? [] : null),
    wayland,
    services: overrides,
  })
  const managed_by = managed_by_of({ managed_by: context.managed_by ?? env('DOMINUX_MANAGED_BY') ?? 'auto' })
  const systemd_context = await probe_systemd_context(prepared, names, managed_by, context)
  const resolve_context = {
    ...context,
    ...systemd_context,
    runtime,
    profile: profile.name,
    services: overrides,
    enabled: names,
    wayland: wayland?.active === true,
    managed_by,
  }
  const known = [...CATALOG]
  const { units, errors } = await collect_units(names, resolve_context, known)
  for (const unit of app_units(profile, known)) units.push(unit)
  const with_exec = await apply_profile_exec({
    units,
    wm_command,
    resident,
    bar_command,
    server_argv,
    external_server,
  })
  if (errors.length > 0) return { ok: false, errors }
  const plan = build_plan(sorted_units(with_exec), { known })
  if (!plan.ok) return { ok: false, errors: plan.errors }
  return { ok: true, plan, units: plan.units, rows: Object.values(plan.units) }
}
