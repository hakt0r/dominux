const ERROR_LABELS = Object.freeze({
  'org.bluez.Error.AlreadyExists': 'already paired',
  'org.bluez.Error.AuthenticationCanceled': 'authentication canceled',
  'org.bluez.Error.AuthenticationFailed': 'authentication failed',
  'org.bluez.Error.AuthenticationRejected': 'authentication rejected',
  'org.bluez.Error.AuthenticationTimeout': 'authentication timed out',
  'org.bluez.Error.ConnectionAttemptFailed': 'connection failed',
  'org.bluez.Error.DoesNotExist': 'device not found',
  'org.bluez.Error.InProgress': 'operation in progress',
  'org.bluez.Error.InvalidArguments': 'invalid arguments',
  'org.bluez.Error.NotAuthorized': 'not authorized',
  'org.bluez.Error.NotAvailable': 'not available',
  'org.bluez.Error.NotReady': 'adapter not ready',
  'org.bluez.Error.NotSupported': 'not supported',
  'org.bluez.Error.Rejected': 'rejected',
  'org.bluez.Error.Canceled': 'canceled',
  'org.freedesktop.DBus.Error.AccessDenied': 'permission denied',
  'org.freedesktop.DBus.Error.NameHasNoOwner': 'Bluetooth service is not running',
  'org.freedesktop.DBus.Error.NoReply': 'Bluetooth service did not respond',
  'org.freedesktop.DBus.Error.ServiceUnknown': 'Bluetooth service is not running',
  'timeout': 'timed out',
})
const FAILED_NAMES = Object.freeze(['org.bluez.Error.Failed', 'org.freedesktop.DBus.Error.Failed'])
const fallback_error = (name, message) => {
  if (message !== '' && message !== name && !message.startsWith('org.')) return message
  return name.startsWith('org.') ? 'Bluetooth error' : name !== '' ? name : 'Bluetooth error'
}
export const error_text = (error) => {
  if (error === null || error === undefined) return ''
  if (typeof error === 'string') {
    if (ERROR_LABELS[error] !== undefined) return ERROR_LABELS[error]
    return error.startsWith('org.') ? 'Bluetooth error' : error
  }
  const name = String(error.name ?? '')
  const message = String(error.message ?? '')
  if (FAILED_NAMES.includes(name)) return message !== '' && message !== name ? message : 'operation failed'
  const label = ERROR_LABELS[name]
  if (label !== undefined) return label
  return fallback_error(name, message)
}
