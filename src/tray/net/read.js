import { unwrap_variant as unwrap } from '../value.js'
import { address_text, compact, family_of } from './address.js'
import {
  ACTIVE_IFACE,
  AP_IFACE,
  DEVICE_IFACE,
  get_settings,
  IP4_IFACE,
  IP6_IFACE,
  list_connections,
  NM_IFACE,
  NM_PATH,
  read_properties,
  ROOT,
  WIRELESS_IFACE,
} from './backend.js'
import { decode_ssid, security_of } from './security.js'
import { error_text, unavailable } from './status.js'
import {
  active_state_name,
  band_of,
  CARRIER_FLAG,
  device_state_name,
  MODEM,
  type_name,
  UNAVAILABLE,
  WIFI,
} from './types.js'
const text = (value) => String(value ?? '')
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const optional_number = (value) => (Number.isFinite(Number(value)) ? Number(value) : null)
const list = (value) => (Array.isArray(value) ? value : [])
const valid_path = (value) => (typeof value === 'string' && value !== '' && value !== ROOT ? value : null)
const prop = (properties, name) => (properties instanceof Map ? properties.get(name) : undefined)
const clamp_signal = (value) => Math.max(0, Math.min(100, number(value)))
export const read_snapshot = async (bus) => {
  const manager = await read_properties(bus, NM_PATH, NM_IFACE)
  if (manager instanceof Error) return unavailable(error_text(manager))
  const devices = await read_devices(bus, list(prop(manager, 'Devices')))
  const active = await read_active_connections(bus, list(prop(manager, 'ActiveConnections')))
  const addresses = await read_addresses(bus, devices, active)
  const profiles = await read_profiles(bus)
  const access_points = await read_access_points(bus, devices)
  return assemble({ manager, devices, active, addresses, profiles, access_points })
}
const enabled_property = (manager, name) => prop(manager, name) !== false
const has_wwan_modem = (devices) => devices.some((device) => device.type === MODEM && device.state !== UNAVAILABLE)
const assemble = ({ manager, devices, active, addresses, profiles, access_points }) => ({
  available: true,
  error: null,
  wireless_enabled: prop(manager, 'WirelessEnabled') === true,
  wireless_hardware_enabled: enabled_property(manager, 'WirelessHardwareEnabled'),
  wwan_enabled: prop(manager, 'WwanEnabled') === true,
  wwan_hardware_enabled: enabled_property(manager, 'WwanHardwareEnabled'),
  wwan_supported: has_wwan_modem(devices),
  networking_enabled: enabled_property(manager, 'NetworkingEnabled'),
  connectivity: number(prop(manager, 'Connectivity')),
  state: number(prop(manager, 'State')),
  primary_connection: valid_path(prop(manager, 'PrimaryConnection')),
  devices: devices.map((device) => with_address(device, addresses)),
  access_points,
  active_connections: active.map((connection) => with_address(connection, addresses)),
  profiles,
})
const with_address = (entry, addresses) => {
  const ip4 = addresses.ip4.get(entry.ip4_config) ?? ''
  const ip6 = addresses.ip6.get(entry.ip6_config) ?? ''
  return { ...entry, ip4, ip6, ip: compact(ip4, ip6) }
}
const read_devices = async (bus, paths) =>
  (await Promise.all(paths.map((path) => read_device(bus, path)))).filter((row) => row !== null)
const read_device = async (bus, path) => {
  const properties = await read_properties(bus, path, DEVICE_IFACE)
  if (properties instanceof Error) return null
  const type = number(prop(properties, 'DeviceType'))
  const device = device_of(path, properties, type)
  if (type !== WIFI) return device
  const wireless = await read_properties(bus, path, WIRELESS_IFACE)
  return wireless instanceof Error ? device : with_wireless(device, wireless)
}
const device_of = (path, properties, type) => {
  const state = number(prop(properties, 'State'))
  return {
    path,
    type,
    type_name: type_name(type),
    interface: text(prop(properties, 'Interface')),
    state,
    state_name: device_state_name(state),
    active_connection: valid_path(prop(properties, 'ActiveConnection')),
    ip4_config: valid_path(prop(properties, 'Ip4Config')),
    ip6_config: valid_path(prop(properties, 'Ip6Config')),
    carrier: prop(properties, 'Carrier') === true || (number(prop(properties, 'InterfaceFlags')) & CARRIER_FLAG) !== 0,
  }
}
const with_wireless = (device, properties) => ({
  ...device,
  wireless: {
    access_points: list(prop(properties, 'AccessPoints')),
    active_access_point: valid_path(prop(properties, 'ActiveAccessPoint')),
    last_scan: optional_number(prop(properties, 'LastScan')),
  },
})
const read_access_points = async (bus, devices) => {
  const owners = new Map()
  for (const device of devices) {
    for (const path of device.wireless?.access_points ?? []) if (!owners.has(path)) owners.set(path, device)
  }
  const active = new Set(devices.map((device) => device.wireless?.active_access_point).filter(Boolean))
  const rows = await Promise.all([...owners].map(async ([path, device]) => {
    const properties = await read_properties(bus, path, AP_IFACE)
    return properties instanceof Error ? null : access_point_of(path, device.path, properties, active.has(path))
  }))
  return rows.filter((row) => row !== null)
}
export const access_point_of = (path, device_path, properties, active) => {
  const flags = number(prop(properties, 'Flags'))
  const wpa_flags = number(prop(properties, 'WpaFlags'))
  const rsn_flags = number(prop(properties, 'RsnFlags'))
  const frequency = number(prop(properties, 'Frequency'))
  const security = security_of(flags, wpa_flags, rsn_flags)
  return {
    path,
    device_path,
    ssid: decode_ssid(prop(properties, 'Ssid')),
    strength: clamp_signal(prop(properties, 'Strength')),
    frequency,
    band: band_of(frequency),
    flags,
    wpa_flags,
    rsn_flags,
    security: security.label,
    security_kind: security.kind,
    key_mgmt: security.key_mgmt,
    active,
  }
}
const read_active_connections = async (bus, paths) => {
  const rows = await Promise.all(paths.map(async (path) => {
    const properties = await read_properties(bus, path, ACTIVE_IFACE)
    return properties instanceof Error ? null : active_connection_of(path, properties)
  }))
  return rows.filter((row) => row !== null)
}
export const active_connection_of = (path, properties) => {
  const state = number(prop(properties, 'State'))
  return {
    path,
    connection: valid_path(prop(properties, 'Connection')),
    id: text(prop(properties, 'Id')),
    uuid: text(prop(properties, 'Uuid')),
    type: text(prop(properties, 'Type')),
    devices: list(prop(properties, 'Devices')),
    state,
    state_name: active_state_name(state),
    default: prop(properties, 'Default') === true,
    vpn: prop(properties, 'Vpn') === true,
    ip4_config: valid_path(prop(properties, 'Ip4Config')),
    ip6_config: valid_path(prop(properties, 'Ip6Config')),
  }
}
const unique = (values) => [...new Set(values.filter((value) => value !== null && value !== undefined))]
const read_addresses = async (bus, devices, active) => {
  const paths = (key) =>
    unique([...devices.map((device) => device[key]), ...active.map((connection) => connection[key])])
  const family = async (key, name) =>
    new Map(
      await Promise.all(
        paths(key).map(async (path) => {
          const properties = await read_properties(bus, path, name === 'ipv6' ? IP6_IFACE : IP4_IFACE)
          return [path, properties instanceof Error ? '' : address_text(properties, name)]
        }),
      ),
    )
  return { ip4: await family('ip4_config', 'ipv4'), ip6: await family('ip6_config', 'ipv6') }
}
export const read_profiles = async (bus) => {
  const paths = await list_connections(bus)
  if (paths instanceof Error) return []
  const rows = await Promise.all(paths.map(async (path) => {
    const raw = await get_settings(bus, path)
    return raw instanceof Error ? null : parse_profile(path, raw)
  }))
  return rows.filter((row) => row !== null)
}
const plain_settings = (raw) => {
  const outer = raw instanceof Map ? raw : new Map()
  return new Map(
    [...outer].map((
      [name, values],
    ) => [
      name,
      new Map([...(values instanceof Map ? values : new Map())].map(([key, value]) => [key, unwrap(value)])),
    ]),
  )
}
export const parse_profile = (path, raw) => {
  const settings = plain_settings(raw)
  const connection = settings.get('connection') ?? new Map()
  const wireless = settings.get('802-11-wireless') ?? new Map()
  const security = settings.get('802-11-wireless-security') ?? new Map()
  const type = text(connection.get('type'))
  return {
    path,
    uuid: text(connection.get('uuid')),
    name: text(connection.get('id')),
    type,
    autoconnect: connection.get('autoconnect') !== false,
    ssid: decode_ssid(wireless.get('ssid')),
    key_mgmt: text(security.get('key-mgmt')),
    ipv4: family_of(settings.get('ipv4') ?? new Map(), 'ipv4'),
    ipv6: family_of(settings.get('ipv6') ?? new Map(), 'ipv6'),
    is_wifi: type === '802-11-wireless',
    is_wired: type === '802-3-ethernet' || type === 'ethernet',
    is_vpn: type === 'vpn' || type === 'wireguard',
  }
}
