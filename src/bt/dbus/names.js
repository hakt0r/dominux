export const BLUEZ_NAME = 'org.bluez'
export const ROOT_PATH = '/'
export const BLUEZ_PATH = '/org/bluez'
export const DBUS_PATH = '/org/freedesktop/DBus'
export const DBUS_IFACE = 'org.freedesktop.DBus'
export const OBJECT_MANAGER = 'org.freedesktop.DBus.ObjectManager'
export const PROPERTIES = 'org.freedesktop.DBus.Properties'
export const INTROSPECTABLE = 'org.freedesktop.DBus.Introspectable'
export const ADAPTER_IFACE = 'org.bluez.Adapter1'
export const DEVICE_IFACE = 'org.bluez.Device1'
export const BATTERY_IFACE = 'org.bluez.Battery1'
export const AGENT_MANAGER_IFACE = 'org.bluez.AgentManager1'
export const AGENT_IFACE = 'org.bluez.Agent1'
export const MEDIA_IFACE = 'org.bluez.Media1'
export const MEDIA_ENDPOINT_IFACE = 'org.bluez.MediaEndpoint1'
export const MEDIA_TRANSPORT_IFACE = 'org.bluez.MediaTransport1'
export const MEDIA_PLAYER_IFACE = 'org.bluez.MediaPlayer1'
export const MEDIA_CONTROL_IFACE = 'org.bluez.MediaControl1'
export const GATT_MANAGER_IFACE = 'org.bluez.GattManager1'
export const GATT_SERVICE_IFACE = 'org.bluez.GattService1'
export const GATT_CHARACTERISTIC_IFACE = 'org.bluez.GattCharacteristic1'
export const GATT_DESCRIPTOR_IFACE = 'org.bluez.GattDescriptor1'
export const PROFILE_MANAGER_IFACE = 'org.bluez.ProfileManager1'
export const PROFILE_IFACE = 'org.bluez.Profile1'
export const LE_ADVERTISING_MANAGER_IFACE = 'org.bluez.LEAdvertisingManager1'
export const LE_ADVERTISEMENT_IFACE = 'org.bluez.LEAdvertisement1'
export const NETWORK_IFACE = 'org.bluez.Network1'
export const NETWORK_SERVER_IFACE = 'org.bluez.NetworkServer1'
export const OBEX_SERVICE = 'org.bluez.obex'
export const OBEX_CLIENT_IFACE = 'org.bluez.obex.Client1'
export const OBEX_SESSION_IFACE = 'org.bluez.obex.Session1'
export const OBEX_TRANSFER_IFACE = 'org.bluez.obex.Transfer1'
export const OBEX_AGENT_MANAGER_IFACE = 'org.bluez.obex.AgentManager1'
export const OBEX_AGENT_IFACE = 'org.bluez.obex.Agent1'

export const ERROR = Object.freeze({
  AlreadyExists: 'org.bluez.Error.AlreadyExists',
  DoesNotExist: 'org.bluez.Error.DoesNotExist',
  Failed: 'org.bluez.Error.Failed',
  InProgress: 'org.bluez.Error.InProgress',
  InvalidArguments: 'org.bluez.Error.InvalidArguments',
  NotAuthorized: 'org.bluez.Error.NotAuthorized',
  NotAvailable: 'org.bluez.Error.NotAvailable',
  NotConnected: 'org.bluez.Error.NotConnected',
  NotReady: 'org.bluez.Error.NotReady',
  NotSupported: 'org.bluez.Error.NotSupported',
  Rejected: 'org.bluez.Error.Rejected',
  Canceled: 'org.bluez.Error.Canceled',
  UnknownMethod: 'org.freedesktop.DBus.Error.UnknownMethod',
  UnknownObject: 'org.freedesktop.DBus.Error.UnknownObject',
  UnknownInterface: 'org.freedesktop.DBus.Error.UnknownInterface',
  InvalidArgs: 'org.freedesktop.DBus.Error.InvalidArgs',
  NoReply: 'org.freedesktop.DBus.Error.NoReply',
  ServiceUnknown: 'org.freedesktop.DBus.Error.ServiceUnknown',
  NameExists: 'org.freedesktop.DBus.Error.NameExists',
})

const DOTTED_NAME = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)+$/

export const named_error = (name, detail = '') => {
  const error = new Error(detail || name)
  error.name = name
  return error
}

export const bluez_error = (name, detail = '') => {
  const resolved = Object.hasOwn(ERROR, name) ? ERROR[name] : name
  return named_error(resolved, detail)
}

export const error_name = (error) => {
  const name = error?.name
  if (typeof name === 'string' && DOTTED_NAME.test(name)) return name
  return ERROR.Failed
}

export const error_reason = (error) => {
  if (typeof error?.message === 'string' && error.message !== '') return error.message
  return error_name(error)
}
