import { env, readFile } from 'rt:io'
import { CATALOG, BY_NAME } from '../service/catalog/index.js'
import { resolve_service, helper_definitions } from '../service/resolve.js'
import { argv_for_exec } from '../service/exec.js'
import { managed_by_of } from '../service/delegate.js'
import { probe_definitions as probe_systemd } from '../service/systemd.js'
import { read_services_config, merge_choices, services_config_path } from '../service/config.js'
import { flag_service_choices } from './config.js'
import { normalize } from '../../src/service/definition.js'
import { build_plan } from '../../src/service/plan.js'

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
const the_null = () => null
const mapped_services = (value) => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).map(([key, raw]) => [key, raw === 'external' ? 'system' : raw]))
}
const file_choices = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await Promise.resolve().then(() => JSON.parse(text)).catch(the_null)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  return mapped_services(parsed.services !== undefined && typeof parsed.services === 'object' ? parsed.services : parsed)
}

export const load_session_overrides = async (config_dir, profile, flags = null) => {
  const path = services_config_path(config_dir)
  const read = await read_services_config(path)
  const flag_choices = flag_service_choices(flags ?? {})
  if (flag_choices instanceof Error) return flag_choices
  const fromFile = await file_choices(path)
  return merge_choices(read.services, fromFile, mapped_services(profile?.services), flag_choices)
}

const candidate_names = ({ profile, wm_command, resident, bar_command, server, wayland, services }) => {
  const names = new Set()
  if (server !== null) names.add('server')
  for (const id of profile.components) {
    const name = COMPONENT_SERVICES[id]
    if (name !== undefined) names.add(name)
  }
  if (wm_command === null) names.delete('wm')
  if (resident === null || wm_command === null) names.delete('launcher')
  if (bar_command === null) names.delete('bar')
  else names.add('bar')
  if (wayland?.active === true) names.add('wayland')
  const choices = services ?? profile.services ?? {}
  for (const [name, choice] of Object.entries(choices)) {
    if (choice === 'off' || choice === false) names.delete(name)
    else if (BY_NAME[name]?.scope === 'session') names.add(name)
  }
  for (const name of SKIP_BY_DEFAULT) {
    if (choices[name] === undefined) names.delete(name)
  }
  return names
}

const normalize_raw = (raw) => normalize(raw).definition ?? null

const app_units = (profile, known) => {
  const base = BY_NAME.apps
  if (base === undefined || !Array.isArray(profile.apps)) return []
  const units = []
  for (const [index, command] of profile.apps.entries()) {
    const raw = {
      ...base,
      name: `app-${index + 1}`,
      description: String(command),
      exec: { binary: '/bin/sh', args: ['-c', String(command)] },
      after: ['wm'],
      enabledBy: [],
    }
    const definition = normalize_raw(raw)
    if (definition === null) continue
    units.push({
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
    })
    known.push(definition)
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

const live_dbussystem_socket = (raw, context) => raw?.name === 'dbus-system' &&
  (raw.sockets ?? []).some((socket) => typeof socket.path === 'string' && socket.path.startsWith('/') &&
    (typeof context.live_sockets?.has === 'function'
      ? context.live_sockets.has(socket.path)
      : (context.live_sockets ?? []).includes(socket.path)))

const safe_context = (raw, context) => {
  if (!live_dbussystem_socket(raw, context) || context.services?.['dbus-system'] === 'off') return context
  return { ...context, services: { ...(context.services ?? {}), 'dbus-system': 'inherit' } }
}

const resolved_unit = async (name, context, known) => {
  const raw = BY_NAME[name]
  if (raw === undefined) return []
  const definition = SYSTEM_UNTIL_BUILTIN_LANDS.has(name) && context.services?.[name] === undefined
    ? { ...raw, prefer: 'system' }
    : raw
  const resolved = resolve_service(definition, safe_context(raw, context))
  if (!resolved.ok) return [{ error: resolved.errors?.[0]?.message ?? `invalid definition ${name}` }]
  if (resolved.mode === 'disabled') return []
  if (resolved.mode === 'missing' && !PROFILE_DRIVEN.has(name)) return []
  const unit = profile_unit(resolved, {})
  if (unit.mode === 'inherit' || unit.mode === 'builtin' || unit.mode === 'system' || unit.mode === 'bundle') {
    unit.argv = unit.mode === 'inherit' ? null : await argv_for_exec(resolved.exec)
  }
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
  return [unit, ...extra]
}

const apply_profile_exec = async ({ units, profile, wm_command, resident, bar_command, server_argv, external_server }) => {
  const by_name = new Map(units.map((unit) => [unit.name, unit]))
  const ensure = (name, make) => {
    const existing = by_name.get(name)
    const unit = make(existing)
    if (unit === null) by_name.delete(name)
    else by_name.set(name, unit)
  }
  ensure('server', (unit) => {
    if (unit === undefined) return null
    if (external_server === true) return { ...unit, manager: 'host', mode: 'inherit', argv: null, exec: null, host: 'attach' }
    if (server_argv === null) return null
    return { ...unit, manager: 'session', mode: 'builtin', argv: server_argv, exec: { binary: server_argv[0], args: server_argv.slice(1) } }
  })
  ensure('wm', (unit) => (unit === undefined || wm_command === null ? null : { ...unit, shell: wm_command, manager: 'session' }))
  ensure('launcher', (unit) => (unit === undefined || resident === null || wm_command === null ? null : { ...unit, shell: resident, manager: 'session' }))
  ensure('bar', (unit) => {
    if (unit === undefined) return bar_command === null ? null : { name: 'bar', definition: normalize_raw(BY_NAME.bar), mode: 'system', enabled: true, manager: 'session', exec: { binary: bar_command[0], args: bar_command.slice(1) }, argv: bar_command }
    if (bar_command === null) return null
    return { ...unit, manager: 'session', argv: bar_command, exec: { binary: bar_command[0], args: bar_command.slice(1) } }
  })
  return units.map((unit) => by_name.get(unit.name)).filter(Boolean)
}

const catalog_index = new Map(CATALOG.map((entry, index) => [entry.name, index]))

const rank_of = (unit) => {
  if (catalog_index.has(unit.name)) return catalog_index.get(unit.name)
  const anchor = (unit.definition?.after ?? []).find((dep) => catalog_index.has(dep))
  return anchor === undefined ? CATALOG.length + 1 : catalog_index.get(anchor) + 0.1
}

const sorted_units = (units) => [...units].sort((left, right) => rank_of(left) - rank_of(right))

export const build_session_services = async (prepared) => {
  const {
    profile, context, runtime, wayland, wm_command, resident, bar_command, apps,
    server_argv, external_server, overrides,
  } = prepared
  const names = candidate_names({ profile, wm_command, resident, bar_command, server: server_argv ?? (external_server === true ? [] : null), wayland, services: overrides })
  const managed_by = managed_by_of({ managed_by: context.managed_by ?? env('DOMINUX_MANAGED_BY') ?? 'auto' })
  const probe_entries = [...names].map((name) => BY_NAME[name]).filter((entry) => entry !== undefined)
  const systemd_context = managed_by === 'session' || context.systemd_probe === false
    ? {}
    : await probe_systemd(probe_entries, { run: prepared.systemd_run, uid: context.uid, root: prepared.root }).catch(() => ({}))
  const resolve_context = {
    ...context, ...systemd_context, runtime, profile: profile.name, services: overrides, enabled: names,
    wayland: wayland?.active === true, managed_by,
  }
  const known = [...CATALOG]
  const units = []
  const errors = []
  for (const name of names) {
    const produced = await resolved_unit(name, resolve_context, known)
    for (const item of produced) {
      if (item.error !== undefined) errors.push({ field: name, message: item.error })
      else units.push(item)
    }
  }
  for (const unit of app_units(profile, known)) units.push(unit)
  const with_exec = await apply_profile_exec({ units, profile, wm_command, resident, bar_command, server_argv, external_server })
  if (errors.length > 0) return { ok: false, errors }
  const plan = build_plan(sorted_units(with_exec), { known })
  if (!plan.ok) return { ok: false, errors: plan.errors }
  return { ok: true, plan, units: plan.units, rows: Object.values(plan.units) }
}
