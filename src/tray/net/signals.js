import { unwrap_variant } from '../value.js'
import {
  ACTIVE_PREFIX,
  APS_PREFIX,
  BUS_NAME,
  BUS_PATH,
  DEVICES_PREFIX,
  NM_IFACE,
  NM_PATH,
  PROPERTIES,
  ROOT,
  SETTINGS_CONN_IFACE,
  SETTINGS_IFACE,
  SETTINGS_PATH,
  WIRELESS_IFACE,
} from './backend.js'
import { decode_ssid, security_of } from './security.js'
import { active_state_name, band_of, CARRIER_FLAG, device_state_name } from './types.js'
const text = (value) => String(value ?? '')
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const valid_path = (value) => (typeof value === 'string' && value !== '' && value !== ROOT ? value : null)
const changed_properties = (info) => Array.isArray(info?.body) && info.body[1] instanceof Map ? info.body[1] : new Map()
const invalidated_properties = (info) => Array.isArray(info?.body) && Array.isArray(info.body[2]) ? info.body[2] : []
const variant_value = (properties, name) => unwrap_variant(properties.get(name))
export const subscribe = (bus, handlers) => {
  const rules = [
    [{ path: NM_PATH, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.manager],
    [{ path: NM_PATH, interface: NM_IFACE, member: 'DeviceAdded' }, handlers.reconcile],
    [{ path: NM_PATH, interface: NM_IFACE, member: 'DeviceRemoved' }, handlers.reconcile],
    [{ path_namespace: DEVICES_PREFIX, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.device],
    [{ path_namespace: DEVICES_PREFIX, interface: WIRELESS_IFACE, member: 'AccessPointAdded' }, handlers.reconcile],
    [{ path_namespace: DEVICES_PREFIX, interface: WIRELESS_IFACE, member: 'AccessPointRemoved' }, handlers.reconcile],
    [{ path_namespace: APS_PREFIX, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.access_point],
    [{ path_namespace: ACTIVE_PREFIX, interface: PROPERTIES, member: 'PropertiesChanged' }, handlers.active],
    [{ path: SETTINGS_PATH, interface: SETTINGS_IFACE, member: 'NewConnection' }, handlers.reconcile],
    [{ path: SETTINGS_PATH, interface: SETTINGS_IFACE, member: 'ConnectionRemoved' }, handlers.reconcile],
    [{ path_namespace: SETTINGS_PATH, interface: SETTINGS_CONN_IFACE, member: 'Updated' }, handlers.reconcile],
    [{ path: BUS_PATH, interface: BUS_NAME, member: 'NameOwnerChanged' }, handlers.name_owner],
  ]
  return rules.map(([rule, handler]) => bus.on(rule, handler)).filter((off) => typeof off === 'function')
}
const flag = (changed, name, state, key) => {
  if (!changed.has(name)) return
  const value = variant_value(changed, name)
  if (typeof value === 'boolean') state[key] = value
}
export const apply_manager = (state, info) => {
  const changed = changed_properties(info)
  const invalidated = invalidated_properties(info)
  flag(changed, 'WirelessEnabled', state, 'wireless_enabled')
  flag(changed, 'WirelessHardwareEnabled', state, 'wireless_hardware_enabled')
  flag(changed, 'WwanEnabled', state, 'wwan_enabled')
  flag(changed, 'WwanHardwareEnabled', state, 'wwan_hardware_enabled')
  flag(changed, 'NetworkingEnabled', state, 'networking_enabled')
  if (changed.has('Connectivity')) state.connectivity = number(variant_value(changed, 'Connectivity'))
  if (changed.has('PrimaryConnection')) {
    state.primary_connection = valid_path(variant_value(changed, 'PrimaryConnection'))
  }
  if (changed.has('State')) state.state = number(variant_value(changed, 'State'))
  return invalidated.length > 0 || changed.has('Devices') || changed.has('ActiveConnections')
}
export const apply_device = (state, info) => {
  const device = state.devices.find((entry) => entry.path === info.path)
  if (device === undefined) return true
  const changed = changed_properties(info)
  if (invalidated_properties(info).length > 0) return true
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
  if (invalidated_properties(info).length > 0) return true
  if (changed.has('Ssid')) ap.ssid = decode_ssid(variant_value(changed, 'Ssid'))
  if (changed.has('Strength')) ap.strength = Math.max(0, Math.min(100, number(variant_value(changed, 'Strength'))))
  if (changed.has('Frequency')) {
    ap.frequency = number(variant_value(changed, 'Frequency'))
    ap.band = band_of(ap.frequency)
  }
  if (changed.has('Flags') || changed.has('WpaFlags') || changed.has('RsnFlags')) {
    if (changed.has('Flags')) ap.flags = number(variant_value(changed, 'Flags'))
    if (changed.has('WpaFlags')) ap.wpa_flags = number(variant_value(changed, 'WpaFlags'))
    if (changed.has('RsnFlags')) ap.rsn_flags = number(variant_value(changed, 'RsnFlags'))
    const security = security_of(ap.flags, ap.wpa_flags, ap.rsn_flags)
    ap.security = security.label
    ap.security_kind = security.kind
    ap.key_mgmt = security.key_mgmt
  }
  return false
}
export const apply_active = (state, info) => {
  const connection = state.active_connections.find((entry) => entry.path === info.path)
  if (connection === undefined) return true
  const changed = changed_properties(info)
  if (invalidated_properties(info).length > 0) return true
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
  if (changed.has('Vpn')) connection.vpn = variant_value(changed, 'Vpn') === true
  if (changed.has('Ip4Config')) connection.ip4_config = valid_path(variant_value(changed, 'Ip4Config'))
  if (changed.has('Ip6Config')) connection.ip6_config = valid_path(variant_value(changed, 'Ip6Config'))
  return changed.has('Ip4Config') || changed.has('Ip6Config') || changed.has('State')
}
