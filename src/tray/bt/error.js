const ERROR_LABELS = Object.freeze({
  'org.bluez.Error.AlreadyExists': 'already paired',
  'org.bluez.Error.AuthenticationCanceled': 'authentication canceled',
  'org.bluez.Error.AuthenticationFailed': 'authentication failed',
  'org.bluez.Error.AuthenticationRejected': 'authentication rejected',
  'org.bluez.Error.AuthenticationTimeout': 'authentication timed out',
  'org.bluez.Error.ConnectionAttemptFailed': 'connection failed',
  'org.bluez.Error.DoesNotExist': 'device not found',
  'org.bluez.Error.Failed': 'operation failed',
  'org.bluez.Error.InProgress': 'operation in progress',
  'org.bluez.Error.InvalidArguments': 'invalid arguments',
  'org.bluez.Error.NotAuthorized': 'not authorized',
  'org.bluez.Error.NotAvailable': 'not available',
  'org.bluez.Error.NotReady': 'adapter not ready',
  'org.bluez.Error.NotSupported': 'not supported',
  'org.bluez.Error.Rejected': 'rejected',
  'org.bluez.Error.Canceled': 'canceled',
  'org.freedesktop.DBus.Error.AccessDenied': 'permission denied',
  'org.freedesktop.DBus.Error.Failed': 'operation failed',
  'org.freedesktop.DBus.Error.NameHasNoOwner': 'Bluetooth service is not running',
  'org.freedesktop.DBus.Error.NoReply': 'Bluetooth service did not respond',
  'org.freedesktop.DBus.Error.ServiceUnknown': 'Bluetooth service is not running',
  'timeout': 'timed out',
})
const FAILED_NAMES = Object.freeze(['org.bluez.Error.Failed', 'org.freedesktop.DBus.Error.Failed'])
const clean_detail = (value) => {
  const text = String(value ?? '').trim()
  if (!text.startsWith('org.')) return text
  const at = text.indexOf(':')
  return at < 0 ? '' : text.slice(at + 1).trim()
}
const fallback_error = (name, message) => {
  const detail = clean_detail(message)
  if (detail !== '' && detail !== name) return detail
  if (name.startsWith('org.') || name === '') return 'Bluetooth error'
  return name
}
export const error_text = (error) => {
  if (error === null || error === undefined) return ''
  if (typeof error === 'string') {
    if (ERROR_LABELS[error] !== undefined) return ERROR_LABELS[error]
    const detail = clean_detail(error)
    if (detail === '' && error.startsWith('org.')) return 'Bluetooth error'
    return detail
  }
  const name = String(error.name ?? '')
  const message = String(error.message ?? '')
  if (FAILED_NAMES.includes(name)) {
    const detail = clean_detail(message)
    return detail !== '' && detail !== name ? detail : 'operation failed'
  }
  const label = ERROR_LABELS[name]
  if (label !== undefined) return label
  return fallback_error(name, message)
}
