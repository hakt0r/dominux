import {
  ACTIVE_IFACE,
  AP_IFACE,
  DEVICE_IFACE,
  IP4_IFACE,
  NM_IFACE,
  NM_PATH,
  ROOT,
  WIRELESS_IFACE,
  get_settings,
  list_connections,
  read_properties,
} from './backend.js'
import { decode_ssid, security_of } from './security.js'
import { CARRIER_FLAG, WIFI, active_state_name, band_of, device_state_name, type_name } from './types.js'
import { unavailable } from './status.js'

const text = (value) => String(value ?? '')
const number = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
const optional_number = (value) => (Number.isFinite(Number(value)) ? Number(value) : null)
const list = (value) => (Array.isArray(value) ? value : [])
const valid_path = (value) => (typeof value === 'string' && value !== '' && value !== ROOT ? value : null)
const prop = (properties, name) => (properties instanceof Map ? properties.get(name) : undefined)
const clamp_signal = (value) => Math.max(0, Math.min(100, number(value)))

export const read_snapshot = async (bus) => {
  const manager = await read_properties(bus, NM_PATH, NM_IFACE)
  if (manager instanceof Error) return unavailable(manager.message)
  const devices = await read_devices(bus, list(prop(manager, 'Devices')))
  const active = await read_active_connections(bus, list(prop(manager, 'ActiveConnections')))
  const addresses = await read_addresses(bus, devices, active)
  const profiles = await read_profiles(bus)
  const access_points = await read_access_points(bus, devices)
  return assemble({ manager, devices, active, addresses, profiles, access_points })
}

const assemble = ({ manager, devices, active, addresses, profiles, access_points }) => ({
  available: true,
  error: null,
  wireless_enabled: prop(manager, 'WirelessEnabled') === true,
  connectivity: number(prop(manager, 'Connectivity')),
  state: number(prop(manager, 'State')),
  primary_connection: valid_path(prop(manager, 'PrimaryConnection')),
  devices: devices.map((device) => ({ ...device, ip: addresses.get(device.ip4_config) ?? '' })),
  access_points,
  active_connections: active.map((connection) => ({ ...connection, ip: addresses.get(connection.ip4_config) ?? '' })),
  profiles,
})

const read_devices = async (bus, paths) => {
  const rows = await Promise.all(paths.map((path) => read_device(bus, path)))
  return rows.filter((row) => row !== null)
}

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
    carrier: carrier_of(properties),
  }
}

const carrier_of = (properties) =>
  prop(properties, 'Carrier') === true || (number(prop(properties, 'InterfaceFlags')) & CARRIER_FLAG) !== 0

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
  const rows = await Promise.all([...owners].map(([path, device]) => read_access_point(bus, path, device, active)))
  return rows.filter((row) => row !== null)
}

const read_access_point = async (bus, path, device, active) => {
  const properties = await read_properties(bus, path, AP_IFACE)
  if (properties instanceof Error) return null
  return access_point_of(path, device.path, properties, active.has(path))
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
  const rows = await Promise.all(paths.map((path) => read_active_connection(bus, path)))
  return rows.filter((row) => row !== null)
}

const read_active_connection = async (bus, path) => {
  const properties = await read_properties(bus, path, ACTIVE_IFACE)
  if (properties instanceof Error) return null
  return active_connection_of(path, properties)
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
    ip4_config: valid_path(prop(properties, 'Ip4Config')),
  }
}

const read_addresses = async (bus, devices, active) => {
  const paths = unique([
    ...devices.map((device) => device.ip4_config),
    ...active.map((connection) => connection.ip4_config),
  ])
  const rows = await Promise.all(paths.map(async (path) => [path, await read_address(bus, path)]))
  return new Map(rows)
}

const unique = (values) => [...new Set(values.filter((value) => value !== null && value !== undefined))]

const read_address = async (bus, path) => {
  const properties = await read_properties(bus, path, IP4_IFACE)
  if (properties instanceof Error) return ''
  const data = list(prop(properties, 'AddressData'))
  if (data.length > 0) return address_text(data[0])
  const legacy = list(prop(properties, 'Addresses'))
  return legacy.length > 0 ? legacy_text(legacy[0]) : ''
}

const address_text = (entry) => text(unwrap(entry instanceof Map ? entry.get('address') : '')).split('/')[0]

// NM's legacy aau carries a struct in_addr reinterpreted as a u32, so the low
// byte is the first dotted octet; reading it high-to-low reverses the address.
const legacy_text = (entry) => {
  if (!Array.isArray(entry) || entry.length === 0) return ''
  const value = number(entry[0])
  return [value & 255, (value >>> 8) & 255, (value >>> 16) & 255, (value >>> 24) & 255].join('.')
}

export const read_profiles = async (bus) => {
  const paths = await list_connections(bus)
  if (paths instanceof Error) return []
  const rows = await Promise.all(paths.map((path) => read_profile(bus, path)))
  return rows.filter((row) => row !== null)
}

const read_profile = async (bus, path) => {
  const raw = await get_settings(bus, path)
  return raw instanceof Error ? null : parse_profile(path, raw)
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
    is_wifi: type === '802-11-wireless',
    is_wired: type === '802-3-ethernet' || type === 'ethernet',
  }
}

const plain_settings = (raw) => {
  const outer = raw instanceof Map ? raw : new Map()
  return new Map([...outer].map(([name, values]) => [name, plain_section(values)]))
}

const plain_section = (values) => {
  const section = values instanceof Map ? values : new Map()
  return new Map([...section].map(([key, value]) => [key, unwrap(value)]))
}

const unwrap = (value) =>
  value !== null && typeof value === 'object' && 'signature' in value && 'value' in value ? value.value : value
