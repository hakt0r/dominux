import { WORKERS } from '../subsystems/index.js'

export const SCOPES = Object.freeze(['session', 'user', 'system'])
export const KINDS = Object.freeze(['daemon', 'oneshot', 'session', 'inproc'])
export const INHERITS = Object.freeze(['nested', 'host', 'never'])
export const PREFERS = Object.freeze(['builtin', 'system', 'bundle'])
export const RESTARTS = Object.freeze(['no', 'on-failure', 'always'])
export const LOGS = Object.freeze(['auto', 'journal', 'file'])
export const ACTIVATIONS = Object.freeze(['eager', 'on-demand'])
export const HEALTH_KINDS = Object.freeze(['socket', 'dbus-name', 'path', 'watchdog'])

const NAME = /^[a-z][a-z0-9-]*$/
const CAPABILITY = /^CAP_[A-Z0-9_]+$/
const SIGNAL = /^SIG[A-Z0-9_]+$/
const READY_ATOMS = Object.freeze(['notify', 'socket', 'dbus-name', 'immediate'])
const READY_PREFIXES = Object.freeze(['path:', 'dbus-name:'])
const MODE_STRING = /^0?[0-7]{3,4}$/

const FIELDS = new Set(['name', 'description', 'scope', 'kind', 'provides', 'exec', 'component', 'inherit', 'prefer',
  'requires', 'wants', 'after', 'before', 'conflicts', 'sockets', 'ready', 'readyName', 'readyBus',
  'readyTimeoutSec', 'restart', 'restartSec', 'backoff', 'startLimit', 'stableSec', 'stopTimeoutSec',
  'killSignal', 'watchdogSec', 'env', 'envFile', 'runtimeDir', 'stateDir', 'user', 'group', 'groups',
  'capabilities', 'devices', 'cgroup', 'log', 'health', 'fatal', 'enabledBy', 'traceable'])


const make_report = () => {
  const report = { errors: [], warnings: [] }
  report.error = (field, message) => report.errors.push({ field, message })
  report.warn = (field, message) => report.warnings.push({ field, message })
  return report
}

const has_parent = (path) => String(path).split('/').includes('..')

const is_plain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

const text_of = (value, field, report, fallback) => {
  if (value === undefined) return fallback
  if (typeof value !== 'string') {
    report.error(field, 'must be a string')
    return fallback
  }
  return value
}

const string_list = (value, field, report, fallback = []) => {
  if (value === undefined) return fallback
  if (!Array.isArray(value)) {
    report.error(field, 'must be a list of strings')
    return fallback
  }
  const bad = value.find((item) => typeof item !== 'string')
  if (bad !== undefined) {
    report.error(field, 'must be a list of strings')
    return fallback
  }
  return [...value]
}

const one_of = (value, field, allowed, report, fallback) => {
  if (value === undefined) return fallback
  if (!allowed.includes(value)) {
    report.error(field, `must be one of ${allowed.join(', ')}`)
    return fallback
  }
  return value
}

const positive = (value, field, report, fallback) => {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    report.error(field, 'must be a non-negative number')
    return fallback
  }
  return value
}

const positive_int = (value, field, report, fallback) => {
  if (value === undefined) return fallback
  if (!Number.isInteger(value) || value <= 0) {
    report.error(field, 'must be a positive integer')
    return fallback
  }
  return value
}

const normalize_mode = (value, field, report) => {
  if (value === undefined) return 0o600
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value
  if (typeof value === 'string' && MODE_STRING.test(value)) return Number.parseInt(value, 8)
  report.error(field, 'must be an octal mode')
  return 0o600
}

const normalize_socket = (raw, index, report) => {
  const field = `sockets[${index}]`
  if (!is_plain(raw)) {
    report.error(field, 'must be an object')
    return null
  }
  if (raw.accept === true) report.error(`${field}.accept`, 'accept: true is not supported')
  const name = typeof raw.name === 'string' && NAME.test(raw.name) ? raw.name : null
  if (name === null) report.error(`${field}.name`, 'must match ^[a-z][a-z0-9-]*$')
  const path = typeof raw.path === 'string' && raw.path.length > 0 ? raw.path : null
  if (path === null) report.error(`${field}.path`, 'must be a non-empty string')
  else if (!path.startsWith('/') && has_parent(path)) report.error(`${field}.path`, 'must not contain ..')
  if (typeof raw.accept !== 'boolean' && raw.accept !== undefined) report.error(`${field}.accept`, 'must be a boolean')
  const activation = one_of(raw.activation, `${field}.activation`, ACTIVATIONS, report, 'eager')
  if (raw.type !== undefined && raw.type !== 'unix-stream') {
    report.error(`${field}.type`, 'only unix-stream sockets are supported')
  }
  if (name === null || path === null) return null
  return { name, path, mode: normalize_mode(raw.mode, `${field}.mode`, report), accept: false, activation, type: 'unix-stream' }
}

const normalize_sockets = (raw, report) => {
  if (raw === undefined) return []
  if (!Array.isArray(raw)) {
    report.error('sockets', 'must be a list')
    return []
  }
  const sockets = raw.map((entry, index) => normalize_socket(entry, index, report)).filter((entry) => entry !== null)
  const names = new Set()
  const paths = new Set()
  for (const socket of sockets) {
    if (names.has(socket.name)) report.error('sockets', `duplicate socket name ${socket.name}`)
    if (paths.has(socket.path)) report.error('sockets', `duplicate socket path ${socket.path}`)
    names.add(socket.name)
    paths.add(socket.path)
  }
  return sockets
}

const normalize_backoff = (raw, report) => {
  if (raw === undefined) return { initialMs: 500, factor: 2, maxMs: 8000 }
  if (!is_plain(raw)) {
    report.error('backoff', 'must be an object')
    return { initialMs: 500, factor: 2, maxMs: 8000 }
  }
  return {
    initialMs: positive(raw.initialMs, 'backoff.initialMs', report, 500),
    factor: positive(raw.factor, 'backoff.factor', report, 2),
    maxMs: positive(raw.maxMs, 'backoff.maxMs', report, 8000),
  }
}

const normalize_start_limit = (raw, report) => {
  if (raw === undefined) return { count: 5, intervalSec: 10 }
  if (!is_plain(raw)) {
    report.error('startLimit', 'must be an object')
    return { count: 5, intervalSec: 10 }
  }
  return {
    count: positive_int(raw.count, 'startLimit.count', report, 5),
    intervalSec: positive(raw.intervalSec, 'startLimit.intervalSec', report, 10),
  }
}

const normalize_exec = (raw, kind, report) => {
  if (raw === undefined || raw === null) {
    if (kind !== 'inproc') report.error('exec', 'is required unless kind is inproc')
    return null
  }
  if (kind === 'inproc') {
    report.error('exec', 'must be null for inproc services')
    return null
  }
  if (!is_plain(raw)) {
    report.error('exec', 'must be an object')
    return null
  }
  if (raw.builtin !== undefined) {
    const builtin = text_of(raw.builtin, 'exec.builtin', report, '')
    if (typeof builtin === 'string' && !Object.hasOwn(WORKERS, builtin)) {
      report.error('exec.builtin', `unknown worker ${builtin}`)
    }
    if (raw.binary !== undefined) report.error('exec', 'cannot set both builtin and binary')
    return typeof builtin === 'string' && builtin !== '' ? { builtin } : null
  }
  if (raw.binary !== undefined) {
    const binary = text_of(raw.binary, 'exec.binary', report, '')
    const args = string_list(raw.args, 'exec.args', report, [])
    return typeof binary === 'string' && binary !== '' ? { binary, args } : null
  }
  report.error('exec', 'needs builtin or binary')
  return null
}

const normalize_env = (raw, report) => {
  if (raw === undefined) return {}
  if (!is_plain(raw)) {
    report.error('env', 'must be an object')
    return {}
  }
  const env = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') env[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean') env[key] = String(value)
    else report.error(`env.${key}`, 'must be a string')
  }
  return env
}

const normalize_ready = (raw, exec, sockets, kind, report) => {
  const fallback = exec?.builtin !== undefined ? 'notify' : sockets.length > 0 ? 'socket' : 'immediate'
  if (raw === undefined) return fallback
  if (typeof raw !== 'string') {
    report.error('ready', 'must be a string')
    return fallback
  }
  const exact = READY_ATOMS.includes(raw)
  const prefixed = READY_PREFIXES.some((prefix) => raw.startsWith(prefix) && raw.length > prefix.length)
  if (!exact && !prefixed) {
    report.error('ready', 'must be notify, socket, immediate, path:<p> or dbus-name:<n>')
    return fallback
  }
  if (raw.startsWith('path:')) {
    const path = raw.slice('path:'.length)
    if (!path.startsWith('/') && has_parent(path)) report.error('ready', 'path must not contain ..')
  }
  return raw
}

const ready_has_name = (ready) =>
  typeof ready === 'string' && ready.startsWith('dbus-name:') ? ready.slice('dbus-name:'.length) : null

const normalize_ready_name = (raw, ready, report) => {
  const inline = ready_has_name(ready)
  if (raw !== undefined && raw !== null) return text_of(raw, 'readyName', report, null)
  if (inline !== null && inline !== '') return inline
  if (ready === 'dbus-name') report.error('readyName', 'is required when ready is dbus-name')
  return null
}

const normalize_cgroup = (raw, report) => {
  if (raw === undefined) return {}
  if (!is_plain(raw)) {
    report.error('cgroup', 'must be an object')
    return {}
  }
  const out = {}
  for (const key of ['slice', 'memoryMax', 'memoryHigh', 'cpuWeight']) {
    if (raw[key] === undefined) continue
    if (typeof raw[key] !== 'string' && typeof raw[key] !== 'number') report.error(`cgroup.${key}`, 'must be a string or number')
    else out[key] = raw[key]
  }
  if (raw.tasksMax !== undefined) out.tasksMax = positive_int(raw.tasksMax, 'cgroup.tasksMax', report, undefined)
  return out
}

const normalize_health = (raw, report) => {
  if (raw === undefined || raw === null) return null
  if (!is_plain(raw)) {
    report.error('health', 'must be an object')
    return null
  }
  const kind = one_of(raw.kind, 'health.kind', HEALTH_KINDS, report, 'socket')
  const health = { kind }
  if (typeof raw.path === 'string') health.path = raw.path
  if (typeof raw.name === 'string') health.name = raw.name
  if (raw.bus !== undefined) health.bus = one_of(raw.bus, 'health.bus', ['session', 'system'], report, 'session')
  return health
}

const check_scope_privileges = (definition, report) => {
  if (definition.scope !== 'system') {
    if (definition.user !== null) report.error('user', 'only allowed for system scope')
    if (definition.group !== null) report.error('group', 'only allowed for system scope')
    if (definition.groups.length > 0) report.error('groups', 'only allowed for system scope')
    if (definition.capabilities.length > 0) report.error('capabilities', 'only allowed for system scope')
  }
  if (definition.scope !== 'session' && definition.fatal === true) {
    report.error('fatal', 'only allowed for session scope')
  }
}

const check_paths = (raw, report) => {
  for (const field of ['runtimeDir', 'stateDir']) {
    const value = raw[field]
    if (value === undefined || value === null) continue
    if (typeof value !== 'string' || value.length === 0) report.error(field, 'must be a non-empty string or null')
    else if (!value.startsWith('/') && has_parent(value)) report.error(field, 'must not contain ..')
  }
}

const normalize_capabilities = (raw, report) => {
  const caps = string_list(raw, 'capabilities', report, [])
  for (const cap of caps) if (!CAPABILITY.test(cap)) report.error('capabilities', `${cap} is not a CAP_* name`)
  return caps
}

const check_unknown = (raw, report) => {
  for (const key of Object.keys(raw)) if (!FIELDS.has(key)) report.warn(key, 'unknown field ignored')
}

const normalize_name = (raw, report) => {
  if (typeof raw.name === 'string' && NAME.test(raw.name)) return raw.name
  report.error('name', 'must match ^[a-z][a-z0-9-]*$')
  return 'invalid'
}

const normalize_scope = (raw, report) => {
  if (SCOPES.includes(raw.scope)) return raw.scope
  report.error('scope', `must be one of ${SCOPES.join(', ')}`)
  return 'session'
}

const normalize_signal = (raw, report) => {
  if (raw === undefined) return 'SIGTERM'
  if (typeof raw === 'string' && SIGNAL.test(raw)) return raw
  report.error('killSignal', 'must be a SIG* name')
  return 'SIGTERM'
}

const normalize_fields = (raw, report, name, scope, kind) => {
  const exec = normalize_exec(raw.exec, kind, report)
  const sockets = normalize_sockets(raw.sockets, report)
  const ready = normalize_ready(raw.ready, exec, sockets, kind, report)
  const restart = one_of(raw.restart, 'restart', RESTARTS, report, kind === 'daemon' ? 'on-failure' : 'no')
  const fatal = raw.fatal === true || kind === 'session'
  check_paths(raw, report)
  return {
    name,
    description: text_of(raw.description, 'description', report, name),
    scope,
    kind,
    provides: string_list(raw.provides, 'provides', report, []),
    exec,
    component: raw.component === undefined || raw.component === null ? null : text_of(raw.component, 'component', report, null),
    inherit: one_of(raw.inherit, 'inherit', INHERITS, report, 'nested'),
    prefer: one_of(raw.prefer, 'prefer', PREFERS, report, exec?.builtin !== undefined ? 'builtin' : 'system'),
    requires: string_list(raw.requires, 'requires', report, []),
    wants: string_list(raw.wants, 'wants', report, []),
    after: string_list(raw.after, 'after', report, []),
    before: string_list(raw.before, 'before', report, []),
    conflicts: string_list(raw.conflicts, 'conflicts', report, []),
    sockets,
    ready,
    readyName: normalize_ready_name(raw.readyName, ready, report),
    readyBus: one_of(raw.readyBus, 'readyBus', ['session', 'system'], report, 'session'),
    readyTimeoutSec: positive(raw.readyTimeoutSec, 'readyTimeoutSec', report, 30),
    restart,
    restartSec: positive(raw.restartSec, 'restartSec', report, 1),
    backoff: normalize_backoff(raw.backoff, report),
    startLimit: normalize_start_limit(raw.startLimit, report),
    stableSec: positive(raw.stableSec, 'stableSec', report, 60),
    stopTimeoutSec: positive(raw.stopTimeoutSec, 'stopTimeoutSec', report, 5),
    killSignal: normalize_signal(raw.killSignal, report),
    watchdogSec: positive(raw.watchdogSec, 'watchdogSec', report, 0),
    env: normalize_env(raw.env, report),
    envFile: string_list(raw.envFile, 'envFile', report, []),
    runtimeDir: raw.runtimeDir === undefined || raw.runtimeDir === null ? `services/${name}` : raw.runtimeDir,
    stateDir: raw.stateDir === undefined || raw.stateDir === null ? name : raw.stateDir,
    user: raw.user === undefined || raw.user === null ? null : text_of(raw.user, 'user', report, null),
    group: raw.group === undefined || raw.group === null ? null : text_of(raw.group, 'group', report, null),
    groups: string_list(raw.groups, 'groups', report, []),
    capabilities: normalize_capabilities(raw.capabilities, report),
    devices: string_list(raw.devices, 'devices', report, []),
    cgroup: normalize_cgroup(raw.cgroup, report),
    log: one_of(raw.log, 'log', LOGS, report, 'auto'),
    health: normalize_health(raw.health, report),
    fatal,
    enabledBy: string_list(raw.enabledBy, 'enabledBy', report, []),
    traceable: raw.traceable === true,
  }
}


export const normalize = (raw) => {
  const report = make_report()
  if (!is_plain(raw)) {
    report.error('definition', 'must be an object')
    return { ok: false, errors: report.errors, warnings: report.warnings }
  }
  check_unknown(raw, report)
  const name = normalize_name(raw, report)
  const scope = normalize_scope(raw, report)
  const kind = one_of(raw.kind, 'kind', KINDS, report, 'daemon')
  const definition = normalize_fields(raw, report, name, scope, kind)
  check_scope_privileges(definition, report)
  return report.errors.length === 0
    ? { ok: true, definition, warnings: report.warnings }
    : { ok: false, errors: report.errors, warnings: report.warnings }
}

export const normalize_all = (raws) => {
  const definitions = []
  const errors = []
  const warnings = []
  for (const raw of raws ?? []) {
    const result = normalize(raw)
    warnings.push(...result.warnings.map((item) => ({ ...item, name: raw?.name ?? null })))
    if (!result.ok) {
      errors.push(...result.errors.map((item) => ({ ...item, name: raw?.name ?? null })))
      continue
    }
    definitions.push(result.definition)
  }
  return errors.length === 0 ? { ok: true, definitions, warnings } : { ok: false, errors, warnings }
}
