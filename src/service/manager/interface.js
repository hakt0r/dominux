// interface — the org.dominux.ServiceManager D-Bus contract: names, signatures,
// unit property encoding and the error-name mapping shared by server and client.

export const BUS_NAME = 'org.dominux.ServiceManager'
export const OBJECT_PATH = '/org/dominux/ServiceManager'
export const INTERFACE = 'org.dominux.ServiceManager'
export const PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties'

export const ERRORS = Object.freeze({
  UnknownUnit: 'org.dominux.Error.UnknownUnit',
  NotManagable: 'org.dominux.Error.NotManagable',
  Failed: 'org.dominux.Error.Failed',
  PermissionDenied: 'org.dominux.Error.PermissionDenied',
  Timeout: 'org.dominux.Error.Timeout',
  InvalidArgs: 'org.dominux.Error.InvalidArgs',
  UnknownMethod: 'org.freedesktop.DBus.Error.UnknownMethod',
  UnknownInterface: 'org.freedesktop.DBus.Error.UnknownInterface',
  UnknownObject: 'org.freedesktop.DBus.Error.UnknownObject',
})

export const METHODS = Object.freeze({
  ListUnits: Object.freeze({ signature: '', reply: 'as' }),
  GetUnit: Object.freeze({ signature: 's', reply: 'a{sv}' }),
  StartUnit: Object.freeze({ signature: 's', reply: '' }),
  StopUnit: Object.freeze({ signature: 's', reply: '' }),
  RestartUnit: Object.freeze({ signature: 's', reply: '' }),
  Reload: Object.freeze({ signature: '', reply: '' }),
})

export const SIGNALS = Object.freeze({
  UnitStateChanged: 'ssss',
  UnitFailed: 'ssi',
})

const CODE_NAMES = Object.freeze({
  'unknown-unit': ERRORS.UnknownUnit,
  'not-managable': ERRORS.NotManagable,
  failed: ERRORS.Failed,
  'permission-denied': ERRORS.PermissionDenied,
  timeout: ERRORS.Timeout,
  'invalid-request': ERRORS.InvalidArgs,
  'invalid-args': ERRORS.InvalidArgs,
  'needs-root': ERRORS.PermissionDenied,
})

const NAME_CODES = Object.freeze({
  [ERRORS.UnknownUnit]: 'unknown-unit',
  [ERRORS.NotManagable]: 'not-managable',
  [ERRORS.Failed]: 'failed',
  [ERRORS.PermissionDenied]: 'permission-denied',
  [ERRORS.Timeout]: 'timeout',
  [ERRORS.InvalidArgs]: 'invalid-request',
})

export const error_name_of = (code) => CODE_NAMES[code] ?? ERRORS.Failed

export const error_code_of = (name) => {
  if (NAME_CODES[name] !== undefined) return NAME_CODES[name]
  const tail = String(name ?? '').split('.').pop()
  if (tail === 'UnknownUnit') return 'unknown-unit'
  if (tail === 'NotManagable') return 'not-managable'
  if (tail === 'PermissionDenied' || tail === 'AccessDenied') return 'permission-denied'
  if (tail === 'Timeout') return 'timeout'
  if (tail === 'InvalidArgs') return 'invalid-request'
  if (tail === 'Failed') return 'failed'
  return 'failed'
}

const variant = (signature, value) => ({ signature, value })

const int_of = (value) => (Number.isInteger(value) ? value : 0)
const uint_of = (value) => {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : 0
}

const seconds_of = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return value > 1e12 ? value / 1e6 : value
}

export const since_microseconds = (value) => Math.max(0, Math.round(seconds_of(value) * 1e6))

export const unit_properties = (record) => {
  const props = new Map()
  props.set('Name', variant('s', String(record.name ?? '')))
  props.set('Description', variant('s', String(record.description ?? record.name ?? '')))
  props.set('Scope', variant('s', String(record.scope ?? 'session')))
  props.set('Manager', variant('s', String(record.manager ?? 'session')))
  props.set('ActiveState', variant('s', String(record.active ?? 'inactive')))
  props.set('SubState', variant('s', String(record.sub ?? 'dead')))
  props.set('MainPID', variant('u', uint_of(record.mainPid ?? record.pid ?? 0)))
  props.set('ExitCode', variant('i', int_of(record.exitCode ?? 0)))
  props.set('ExitSignal', variant('s', record.exitSignal === null || record.exitSignal === undefined ? '' : String(record.exitSignal)))
  props.set('Restarts', variant('u', uint_of(record.restarts ?? 0)))
  props.set('Since', variant('t', since_microseconds(record.since)))
  props.set('Ready', variant('b', record.ready === true))
  if (record.healthy !== null && record.healthy !== undefined) props.set('Healthy', variant('b', record.healthy === true))
  props.set('Sockets', variant('as', Array.isArray(record.sockets) ? record.sockets.map(String) : []))
  props.set('UnitPath', variant('s', String(record.unitPath ?? '')))
  return props
}

const entry_value = (entry) => (entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry)

export const decode_unit_properties = (props, name = null) => {
  const map = props instanceof Map ? props : new Map(Object.entries(props ?? {}))
  const value = (key) => entry_value(map.get(key))
  const has = (key) => map.has(key)
  return {
    name: value('Name') ?? name ?? '',
    description: value('Description') ?? '',
    scope: value('Scope') ?? 'session',
    manager: value('Manager') ?? 'session',
    active: value('ActiveState') ?? 'inactive',
    sub: value('SubState') ?? 'dead',
    pid: has('MainPID') ? Number(value('MainPID')) || null : null,
    mainPid: has('MainPID') ? Number(value('MainPID')) || null : null,
    exitCode: has('ExitCode') ? Number(value('ExitCode')) : null,
    exitSignal: has('ExitSignal') && value('ExitSignal') !== '' ? String(value('ExitSignal')) : null,
    restarts: Number(value('Restarts') ?? 0),
    since: seconds_of(Number(value('Since') ?? 0)),
    ready: value('Ready') === true,
    healthy: has('Healthy') ? value('Healthy') === true : null,
    sockets: Array.isArray(value('Sockets')) ? value('Sockets').map(String) : [],
    unitPath: value('UnitPath') === '' || value('UnitPath') === undefined ? null : String(value('UnitPath')),
  }
}
