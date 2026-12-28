import { env } from 'rt:io'
import { CATALOG } from '../../service/catalog/index.js'
import { reachable_state, unit_dir as systemd_unit_dir } from '../../service/systemd.js'
import { subsystem_unit_files } from '../../service/install.js'
import { detect_cgroup } from '../../../src/service/cgroup.js'
import { current_identity, effective_capabilities } from '../../../src/service/privileges.js'
import { read_services } from '../../../src/service/state.js'
import { as_false, attempt, the_null } from '../../../src/async.js'
import { can, exists, INPUT_ACCESS_HINT, read_text, row, socket_state, user_groups } from './common.js'
const manager_state = (value) => ({
  reachable: value?.reachable === true,
  state: value?.state ?? (value?.reachable === true ? 'running' : 'unavailable'),
})
const manager_of = async (options) => {
  if (options.manager !== undefined && options.manager !== null) {
    const given = options.manager
    return { user: manager_state(given.user ?? given), system: manager_state(given.system ?? given) }
  }
  return { user: await reachable_state('user', options), system: await reachable_state('system', options) }
}
const manager_detail = ({ user, system }) =>
  user.reachable || system.reachable
    ? `systemd user:${user.state} system:${system.state}`
    : 'builtin supervisor (no systemd)'
export const service_manager_check = async (options = {}) => {
  const managers = await manager_of(options)
  return row('service-manager', true, manager_detail(managers))
}
const service_records = async (options) => {
  const value = options.services
  if (value !== undefined && value !== null) {
    if (Array.isArray(value)) return value
    if (typeof value === 'object' && value.units !== undefined) return Object.values(value.units)
    return Object.values(value)
  }
  const runtime = env('DOMINUX_RUNTIME_DIR')
  const path = options.state_file ?? (runtime ? `${runtime}/services.json` : null)
  if (path === null) return null
  const doc = await read_services(path).catch(the_null)
  return doc === null ? null : Object.values(doc.units ?? {})
}
const services_detail = (records) => {
  const count = (state) => records.filter((record) => record?.active === state).length
  const active = count('active'), failed = count('failed'), inactive = count('inactive')
  const parts = [
    `${active} active`,
    ...(failed > 0 ? [`${failed} failed`] : []),
    ...(inactive > 0 ? [`${inactive} inactive`] : []),
  ]
  return { failed, detail: parts.join(', ') }
}
export const services_check = async (options = {}) => {
  const records = await service_records(options)
  if (records === null) return row('services', true, 'no active supervisor state')
  const { failed, detail } = services_detail(records)
  return row('services', failed === 0, detail, failed === 0 ? null : 'run `dominux subsystem status`')
}
const socket_entry = async (entry, options) => {
  const path = typeof entry === 'string' ? entry : entry.path
  const state = entry !== null && typeof entry === 'object' && typeof entry.state === 'string'
    ? entry.state
    : await socket_state(path, options)
  return { name: typeof entry === 'object' && entry !== null ? entry.name ?? path : path, path, state }
}
const socket_entries = async (options) => {
  const checked = []
  for (const entry of Array.isArray(options.sockets) ? options.sockets : []) {
    checked.push(await socket_entry(entry, options))
  }
  return checked
}
const sockets_detail = (checked) =>
  checked.length === 0 ? 'no declared sockets' : checked.map((entry) => `${entry.name}:${entry.state}`).join(' ')
export const service_sockets_check = async (options = {}) => {
  const checked = await socket_entries(options)
  const bad = checked.filter((entry) => ['conflict', 'permission', 'error'].includes(entry.state))
  return row(
    'service-sockets',
    bad.length === 0,
    sockets_detail(checked),
    bad.length === 0 ? null : 'remove the stale path or use `dominux subsystem install` for socket activation',
  )
}
const device_state = async (path, options) => {
  if (typeof options.device_probe === 'function') {
    const value = await attempt(() => options.device_probe(path))
    return typeof value === 'string' ? value : value === true ? 'ok' : 'missing'
  }
  if (typeof options.readable === 'function') {
    const value = await attempt(() => options.readable(path)).catch(as_false)
    return value === 'ok' || value === 'denied' || value === 'missing' ? value : value === true ? 'ok' : 'missing'
  }
  if (!await exists(path)) return 'missing'
  return await can('-r', path) ? 'ok' : 'denied'
}
const device_states_of = async (devices, options) => {
  const states = {}
  for (const device of devices) {
    states[device] = options.device_states !== undefined && options.device_states[device] !== undefined
      ? options.device_states[device]
      : await device_state(device, options)
  }
  return states
}
const groups_of = async (options) => {
  if (Array.isArray(options.groups)) return options.groups
  if (typeof options.groups === 'string') return options.groups.split(/\s+/).filter(Boolean)
  return user_groups()
}
const caps_devices_detail = ({ identity, caps, devices, states, groups }) =>
  [
    `uid=${identity.uid ?? '?'}`,
    `caps=${caps.length > 0 ? caps.join(',') : 'none'}`,
    ...devices.map((device) => `${device}:${states[device]}`),
    `groups=${groups.length > 0 ? groups.join(',') : 'none'}`,
  ].join(' ')
const caps_devices_hint = (denied) => {
  if (denied.length === 0) return null
  return denied.includes('/dev/snd')
    ? 'add the user to the audio group or log in at the seat'
    : 'check the device permissions for the listed paths'
}
export const caps_devices_check = async (options = {}) => {
  const identity = options.identity ?? await current_identity({ uid: options.uid, readFile: options.readFile })
  const caps = Array.isArray(options.caps) ? options.caps : effective_capabilities(identity)
  const devices = Array.isArray(options.devices) ? options.devices : ['/dev/snd', '/sys/class/bluetooth', '/dev/uhid']
  const states = await device_states_of(devices, options), groups = await groups_of(options)
  const denied = devices.filter((device) => states[device] === 'denied')
  const detail = caps_devices_detail({ identity, caps, devices, states, groups })
  return row('caps-devices', denied.length === 0, detail, caps_devices_hint(denied))
}
const cgroup_detail = (status, mode) => {
  const labels = {
    delegated: `delegated ${status.base ?? ''}`.trim(),
    root: `root ${status.root ?? ''}`.trim(),
    'read-only': `read-only fallback ${status.base ?? status.root ?? ''}`.trim(),
    none: status?.available === false
      ? 'unavailable (builtin supervisor continues)'
      : 'not delegated (builtin supervisor continues)',
  }
  return labels[mode] ?? mode
}
export const cgroups_check = async (options = {}) => {
  const status = options.cgroup ?? await detect_cgroup(options), mode = status?.mode ?? 'none'
  return row('cgroups', true, cgroup_detail(status, mode))
}
const unit_lookup = (options, base) => async (filename) => {
  const path = `${base}/${filename}`
  if (options.files !== undefined && options.files !== null && typeof options.files === 'object') {
    if (Object.hasOwn(options.files, filename)) return options.files[filename]
    if (Object.hasOwn(options.files, path)) return options.files[path]
    return null
  }
  if (typeof options.read_unit === 'function') {
    return await attempt(() => options.read_unit(filename, path)).then((value) => value instanceof Error ? null : value)
  }
  return await read_text(path)
}
const unit_drift_state = async (expected, lookup) => {
  const drifted = [], missing = []
  let installed = 0
  for (const [filename, text] of Object.entries(expected)) {
    const actual = await lookup(filename)
    if (actual === null || actual === undefined) {
      missing.push(filename)
      continue
    }
    installed += 1
    if (String(actual) !== text) drifted.push(filename)
  }
  return { installed, drifted, missing }
}
const unit_drift_detail = (drifted, missing) => {
  const parts = [
    ...(drifted.length > 0 ? [`drifted: ${drifted.join(', ')}`] : []),
    ...(missing.length > 0 ? [`missing: ${missing.join(', ')}`] : []),
  ]
  return parts.join('; ')
}
export const unit_drift_check = async (options = {}) => {
  const scope = options.scope === 'system' ? 'system' : 'user'
  const definitions = options.definitions ?? CATALOG.filter((entry) => (entry.enabledBy ?? []).includes('dominux'))
  const expected = subsystem_unit_files(definitions, { ...options, scope, template: false }).files
  const base = systemd_unit_dir(scope, options), lookup = unit_lookup(options, base)
  const { installed, drifted, missing } = await unit_drift_state(expected, lookup)
  if (installed === 0) return row('unit-drift', true, 'no units installed')
  if (drifted.length === 0 && missing.length === 0) return row('unit-drift', true, `${installed} units match`)
  return row('unit-drift', false, unit_drift_detail(drifted, missing), 'run `dominux subsystem install`')
}
export const service_checks = async (
  options = {},
) => [
  await service_manager_check(options),
  await services_check(options),
  await service_sockets_check(options),
  await caps_devices_check(options),
  await cgroups_check(options),
  await unit_drift_check(options),
]
