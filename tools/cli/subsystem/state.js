import { resolve_service } from '../../service/resolve.js'
import { dbus_get_unit, dbus_list_units, open_dbus_client } from '../../service/route.js'
import { unit_record } from '../../../src/service/state.js'
import { build_plan } from '../../../src/service/plan.js'
import { attempt } from '../../../src/async.js'
import { attempt_null, entries_of } from './common.js'
const has = (collection, value) => {
  if (collection === null || collection === undefined) return false
  if (typeof collection.has === 'function') return collection.has(value)
  if (Array.isArray(collection)) return collection.includes(value)
  return typeof collection === 'object' && collection[value] === true
}
const state_units_of = (deps) => {
  const state = deps.state ?? null
  if (state === null || state === undefined) return {}
  if (typeof state === 'function') return state() ?? {}
  return typeof state.units === 'object' && state.units !== null ? state.units : state
}
const live_system_bus = (raw, context) =>
  raw?.name === 'dbus-system' &&
  (raw.sockets ?? []).some((socket) =>
    typeof socket.path === 'string' && socket.path.startsWith('/') && has(context.live_sockets, socket.path)
  )
const resolve_raw = (raw, context) =>
  live_system_bus(raw, context) && context.services?.['dbus-system'] !== 'off'
    ? resolve_service(raw, { ...context, services: { ...(context.services ?? {}), 'dbus-system': 'inherit' } })
    : resolve_service(raw, context)
export const resolved_rows = (deps) => {
  const rows = [], errors = []
  for (const raw of entries_of(deps)) {
    const res = resolve_raw(raw, deps.context ?? {})
    if (!res.ok) errors.push(...(res.errors ?? []).map((item) => ({ ...item, name: raw?.name ?? null })))
    else rows.push({ raw, res, definition: res.definition, name: res.name })
  }
  return { rows, errors }
}
export const list_rows = (deps = {}) => {
  const units = state_units_of(deps)
  return resolved_rows(deps).rows.map(({ res }) => {
    const record = units[res.name] ?? null
    return {
      name: res.name,
      description: res.definition.description,
      scope: res.definition.scope,
      kind: res.definition.kind,
      mode: res.mode,
      enabled: res.enabled,
      active: record?.active ?? (res.mode === 'inherit' ? 'active' : 'inactive'),
      sub: record?.sub ?? (res.mode === 'inherit' ? 'running' : 'dead'),
      manager: record?.manager ?? res.manager ?? null,
      binary: res.binary ?? null,
      host: res.host ?? null,
      sockets: (res.definition.sockets ?? []).map((socket) => socket.name),
    }
  })
}
const catalog_record = (res) =>
  unit_record(res.definition, {
    manager: res.manager ?? 'none',
    active: res.mode === 'inherit' ? 'active' : 'inactive',
    sub: res.mode === 'inherit' ? 'running' : 'dead',
  })
export const resolved_of = (name, deps) => {
  const raw = entries_of(deps).find((entry) => entry?.name === name)
  if (raw === undefined) return null
  const res = resolve_raw(raw, deps.context ?? {})
  return res.ok ? res : null
}
const with_resolution = (record, name, deps) => {
  if (record === null || record === undefined) return record
  const res = resolved_of(name, deps)
  return res === null ? record : {
    ...record,
    mode: record.mode ?? res.mode,
    manager: record.manager ?? res.manager ?? null,
    scope: record.scope ?? res.definition.scope,
  }
}
const call_source = async (source, name) => {
  if (typeof source === 'function') return attempt_null(() => source(name))
  if (source && typeof source.status === 'function') return attempt_null(() => source.status(name))
  return null
}
const status_of = async (name, deps, dbus = null) => {
  const via_dbus = await dbus_get_unit(dbus, name)
  if (via_dbus !== null && via_dbus !== undefined && !(via_dbus instanceof Error)) {
    return { ok: true, record: with_resolution(via_dbus, name, deps) }
  }
  for (const source of [deps.control, deps.systemd]) {
    const found = await call_source(source, name)
    if (found !== null && found !== undefined) return { ok: true, record: with_resolution(found, name, deps) }
  }
  const state = state_units_of(deps)[name]
  if (state !== undefined && state !== null) return { ok: true, record: with_resolution(state, name, deps) }
  const res = resolved_of(name, deps)
  return res !== null
    ? { ok: true, record: { ...catalog_record(res), mode: res.mode } }
    : { ok: false, unknown: true, name }
}
export const close_client = async (opened) => {
  if (opened.owned && opened.client !== null && typeof opened.client.close === 'function') {
    await attempt(() => opened.client.close())
  }
}
const status_targets = (names, deps) => {
  const targets = names.length > 0
    ? [...names]
    : resolved_rows(deps).rows.filter(({ res }) => res.enabled).map(({ name }) => name)
  if (names.length === 0) {
    targets.splice(0, targets.length, ...new Set([...targets, ...Object.keys(state_units_of(deps))]))
  }
  return targets
}
const collect_status = async (targets, deps, client) => {
  const records = [], unknown = []
  for (const name of targets) {
    const found = await status_of(name, deps, client)
    if (found.ok) records.push(found.record)
    else unknown.push(name)
  }
  return { records, unknown }
}
export const status_entries = async (names, deps = {}) => {
  const opened = await open_dbus_client(deps)
  const targets = status_targets(names, deps)
  try {
    if (names.length === 0 && opened.client !== null) {
      const listed = await dbus_list_units(opened.client)
      if (Array.isArray(listed)) { for (const name of listed) if (!targets.includes(name)) targets.push(name) }
    }
    return await collect_status(targets, deps, opened.client)
  } finally {
    await close_client(opened)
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
      name: socket.name,
      path: socket.path,
      mode: socket.mode,
      activation: socket.activation,
    })),
  }
}
export const plan_entries = (deps = {}) => {
  const { rows, errors } = resolved_rows(deps)
  if (errors.length > 0) return { ok: false, errors }
  const units = rows.filter(({ res }) => res.enabled && res.mode !== 'disabled' && res.mode !== 'missing')
    .map(({ res }) => ({ ...res, definition: res.definition }))
  const plan = build_plan(units, { known: entries_of(deps) })
  if (!plan.ok) return { ok: false, errors: plan.errors }
  return { ok: true, order: plan.order, units: plan.order.map((name) => unit_summary(name, plan)), errors: [] }
}
