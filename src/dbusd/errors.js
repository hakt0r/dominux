export const DRIVER_NAME = 'org.freedesktop.DBus'
export const DRIVER_PATH = '/org/freedesktop/DBus'
export const DRIVER_INTERFACE = 'org.freedesktop.DBus'
export const PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties'
export const INTROSPECTABLE_INTERFACE = 'org.freedesktop.DBus.Introspectable'
export const PEER_INTERFACE = 'org.freedesktop.DBus.Peer'
export const MONITORING_INTERFACE = 'org.freedesktop.DBus.Monitoring'

export const ERROR_NAMES = Object.freeze({
  ServiceUnknown: 'org.freedesktop.DBus.Error.ServiceUnknown',
  NameHasNoOwner: 'org.freedesktop.DBus.Error.NameHasNoOwner',
  NameExists: 'org.freedesktop.DBus.Error.NameExists',
  NoReply: 'org.freedesktop.DBus.Error.NoReply',
  AccessDenied: 'org.freedesktop.DBus.Error.AccessDenied',
  InvalidArgs: 'org.freedesktop.DBus.Error.InvalidArgs',
  InvalidFileContent: 'org.freedesktop.DBus.Error.InvalidFileContent',
  UnknownMethod: 'org.freedesktop.DBus.Error.UnknownMethod',
  UnknownObject: 'org.freedesktop.DBus.Error.UnknownObject',
  UnknownInterface: 'org.freedesktop.DBus.Error.UnknownInterface',
  UnknownProperty: 'org.freedesktop.DBus.Error.UnknownProperty',
  PropertyReadOnly: 'org.freedesktop.DBus.Error.PropertyReadOnly',
  MatchRuleInvalid: 'org.freedesktop.DBus.Error.MatchRuleInvalid',
  MatchRuleNotFound: 'org.freedesktop.DBus.Error.MatchRuleNotFound',
  LimitsExceeded: 'org.freedesktop.DBus.Error.LimitsExceeded',
  Failed: 'org.freedesktop.DBus.Error.Failed',
  SpawnExecFailed: 'org.freedesktop.DBus.Error.Spawn.ExecFailed',
  SpawnChildExited: 'org.freedesktop.DBus.Error.Spawn.ChildExited',
  SpawnChildSignaled: 'org.freedesktop.DBus.Error.Spawn.ChildSignaled',
  SpawnFailed: 'org.freedesktop.DBus.Error.Spawn.Failed',
  SpawnServiceNotFound: 'org.freedesktop.DBus.Error.Spawn.ServiceNotFound',
  SpawnServiceNotValid: 'org.freedesktop.DBus.Error.Spawn.ServiceNotValid',
  SpawnPermissionsInvalid: 'org.freedesktop.DBus.Error.Spawn.PermissionsInvalid',
  SpawnFileInvalid: 'org.freedesktop.DBus.Error.Spawn.FileInvalid',
})
