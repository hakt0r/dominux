export const BUS_NAME = 'org.dominux.ServiceManager',
  OBJECT_PATH = '/org/dominux/ServiceManager',
  INTERFACE = 'org.dominux.ServiceManager'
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
export const SIGNALS = Object.freeze({ UnitStateChanged: 'ssss', UnitFailed: 'ssi' })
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
  return 'failed'
}
const variant = (signature, value) => ({ signature, value }), int_of = (value) => (Number.isInteger(value) ? value : 0)
const uint_of = (value) => {
  const number = Number(value)
  return Number.isInteger(number) && number >= 0 ? number : 0
}
const seconds_of = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return value > 1e12 ? value / 1e6 : value
}
const since_microseconds = (value) => Math.max(0, Math.round(seconds_of(value) * 1e6))
export const unit_properties = (record) => {
  const props = new Map(), set = (key, signature, value) => props.set(key, variant(signature, value))
  set('Name', 's', String(record.name ?? ''))
  set('Description', 's', String(record.description ?? record.name ?? ''))
  set('Scope', 's', String(record.scope ?? 'session'))
  set('Manager', 's', String(record.manager ?? 'session'))
  set('ActiveState', 's', String(record.active ?? 'inactive'))
  set('SubState', 's', String(record.sub ?? 'dead'))
  set('MainPID', 'u', uint_of(record.mainPid ?? record.pid ?? 0))
  set('ExitCode', 'i', int_of(record.exitCode ?? 0))
  set('ExitSignal', 's', record.exitSignal === null || record.exitSignal === undefined ? '' : String(record.exitSignal))
  set('Restarts', 'u', uint_of(record.restarts ?? 0))
  set('Since', 't', since_microseconds(record.since))
  set('Ready', 'b', record.ready === true)
  if (record.healthy !== null && record.healthy !== undefined) set('Healthy', 'b', record.healthy === true)
  set('Sockets', 'as', Array.isArray(record.sockets) ? record.sockets.map(String) : [])
  set('UnitPath', 's', String(record.unitPath ?? ''))
  return props
}
const entry_value = (entry) => (entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry)
export const decode_unit_properties = (props, name = null) => {
  const map = props instanceof Map ? props : new Map(Object.entries(props ?? {})),
    value = (key) => entry_value(map.get(key)),
    has = (key) => map.has(key)
  const pid = has('MainPID') ? Number(value('MainPID')) || null : null
  return {
    name: value('Name') ?? name ?? '',
    description: value('Description') ?? '',
    scope: value('Scope') ?? 'session',
    manager: value('Manager') ?? 'session',
    active: value('ActiveState') ?? 'inactive',
    sub: value('SubState') ?? 'dead',
    pid,
    mainPid: pid,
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
