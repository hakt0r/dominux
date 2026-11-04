import {
  ACTIVE_PREFIX,
  APS_PREFIX,
  DEVICES_PREFIX,
  NM_IFACE,
  NM_PATH,
  PROPERTIES,
  ROOT,
  SETTINGS_IFACE,
  SETTINGS_PATH,
} from './backend.js'
import { decode_ssid, security_of } from './security.js'
import { CARRIER_FLAG, active_state_name, band_of, device_state_name } from './types.js'

const text = (value) => String(value ?? '')
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const valid_path = (value) => (typeof value === 'string' && value !== '' && value !== ROOT ? value : null)

const changed_properties = (info) => {
  const body = Array.isArray(info?.body) ? info.body : []
  return body[1] instanceof Map ? body[1] : new Map()
}

const variant_value = (properties, name) => {
  const value = properties.get(name)
  return value !== null && typeof value === 'object' && 'value' in value ? value.value : value
}

export const subscribe = (bus, handlers) => {
  const rules = [
    [{ path: NM_PATH, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.manager],
    [{ path: NM_PATH, interface: NM_IFACE, member: 'DeviceAdded' }, handlers.reconcile],
    [{ path: NM_PATH, interface: NM_IFACE, member: 'DeviceRemoved' }, handlers.reconcile],
    [{ path_namespace: DEVICES_PREFIX, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.device],
    [{ path_namespace: APS_PREFIX, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.access_point],
    [{ path_namespace: ACTIVE_PREFIX, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.active],
    [{ path: SETTINGS_PATH, interface: SETTINGS_IFACE, member: 'NewConnection' }, handlers.reconcile],
    [{ path: SETTINGS_PATH, interface: SETTINGS_IFACE, member: 'ConnectionRemoved' }, handlers.reconcile],
  ]
  return rules.map(([rule, handler]) => bus.on(rule, handler)).filter((off) => typeof off === 'function')
}

export const apply_manager = (state, info) => {
  const changed = changed_properties(info)
  const wireless = variant_value(changed, 'WirelessEnabled')
  if (typeof wireless === 'boolean') state.wireless_enabled = wireless
  const wwan = variant_value(changed, 'WwanEnabled')
  if (typeof wwan === 'boolean') {
    state.wwan_enabled = wwan
    state.wwan_supported = true
  }
  if (changed.has('Connectivity')) state.connectivity = number(variant_value(changed, 'Connectivity'))
  if (changed.has('PrimaryConnection')) {
    state.primary_connection = valid_path(variant_value(changed, 'PrimaryConnection'))
  }
  if (changed.has('State')) state.state = number(variant_value(changed, 'State'))
  return changed.has('Devices') || changed.has('ActiveConnections')
}

export const apply_device = (state, info) => {
  const device = state.devices.find((entry) => entry.path === info.path)
  if (device === undefined) return true
  const changed = changed_properties(info)
  if (changed.has('State')) {
    device.state = number(variant_value(changed, 'State'))
    device.state_name = device_state_name(device.state)
  }
  if (changed.has('Interface')) device.interface = text(variant_value(changed, 'Interface'))
  if (changed.has('Carrier')) device.carrier = variant_value(changed, 'Carrier') === true
  if (changed.has('InterfaceFlags')) {
    device.carrier = (number(variant_value(changed, 'InterfaceFlags')) & CARRIER_FLAG) !== 0
  }
  if (changed.has('ActiveConnection')) device.active_connection = valid_path(variant_value(changed, 'ActiveConnection'))
  if (changed.has('Ip4Config')) device.ip4_config = valid_path(variant_value(changed, 'Ip4Config'))
  if (changed.has('Ip6Config')) device.ip6_config = valid_path(variant_value(changed, 'Ip6Config'))
  if (changed.has('AccessPoints') || changed.has('ActiveAccessPoint') || changed.has('LastScan')) return true
  return changed.has('ActiveConnection') || changed.has('Ip4Config') || changed.has('Ip6Config')
}

export const apply_access_point = (state, info) => {
  const ap = state.access_points.find((entry) => entry.path === info.path)
  if (ap === undefined) return true
  const changed = changed_properties(info)
  if (changed.has('Ssid')) ap.ssid = decode_ssid(variant_value(changed, 'Ssid'))
  if (changed.has('Strength')) ap.strength = Math.max(0, Math.min(100, number(variant_value(changed, 'Strength'))))
  if (changed.has('Frequency')) {
    ap.frequency = number(variant_value(changed, 'Frequency'))
    ap.band = band_of(ap.frequency)
  }
  apply_security(ap, changed)
  return false
}

const apply_security = (ap, changed) => {
  if (!changed.has('Flags') && !changed.has('WpaFlags') && !changed.has('RsnFlags')) return
  if (changed.has('Flags')) ap.flags = number(variant_value(changed, 'Flags'))
  if (changed.has('WpaFlags')) ap.wpa_flags = number(variant_value(changed, 'WpaFlags'))
  if (changed.has('RsnFlags')) ap.rsn_flags = number(variant_value(changed, 'RsnFlags'))
  const security = security_of(ap.flags, ap.wpa_flags, ap.rsn_flags)
  ap.security = security.label
  ap.security_kind = security.kind
  ap.key_mgmt = security.key_mgmt
}

export const apply_active = (state, info) => {
  const connection = state.active_connections.find((entry) => entry.path === info.path)
  if (connection === undefined) return true
  const changed = changed_properties(info)
  if (changed.has('State')) {
    connection.state = number(variant_value(changed, 'State'))
    connection.state_name = active_state_name(connection.state)
  }
  if (changed.has('Id')) connection.id = text(variant_value(changed, 'Id'))
  if (changed.has('Uuid')) connection.uuid = text(variant_value(changed, 'Uuid'))
  if (changed.has('Type')) connection.type = text(variant_value(changed, 'Type'))
  if (changed.has('Devices')) {
    const devices = variant_value(changed, 'Devices')
    if (Array.isArray(devices)) connection.devices = devices
  }
  if (changed.has('Default')) connection.default = variant_value(changed, 'Default') === true
  if (changed.has('Ip4Config')) connection.ip4_config = valid_path(variant_value(changed, 'Ip4Config'))
  if (changed.has('Ip6Config')) connection.ip6_config = valid_path(variant_value(changed, 'Ip6Config'))
  return changed.has('Ip4Config') || changed.has('Ip6Config') || changed.has('State')
}
