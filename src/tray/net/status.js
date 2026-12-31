import { key_mgmt_label } from './security.js'
import { ACTIVATED, ACTIVATING, DEACTIVATED, ETHERNET, WIFI } from './types.js'
const SIGNAL_GLYPHS = Object.freeze(['󰤯', '󰤟', '󰤢', '󰤥', '󰤨'])
const VPN_TYPES = Object.freeze(['vpn', 'wireguard'])
export const join = (...parts) => parts.filter((part) => part !== '' && part !== null && part !== undefined).join(' · ')
const clean_error = (error) => {
  const text = String(error ?? '').trim()
  if (!text.startsWith('org.')) return text
  const at = text.indexOf(':')
  return at < 0 ? '' : text.slice(at + 1).trim()
}
export const error_text = (error) => {
  const raw = error instanceof Error ? error.message : error
  const detail = clean_error(raw)
  return detail === '' ? 'network action failed' : detail
}
export const unavailable = (error = 'network service unavailable') => ({
  available: false,
  error,
  wireless_enabled: false,
  wireless_hardware_enabled: false,
  wwan_enabled: false,
  wwan_hardware_enabled: false,
  wwan_supported: false,
  networking_enabled: false,
  connectivity: 0,
  state: 0,
  primary_connection: null,
  devices: [],
  access_points: [],
  active_connections: [],
  profiles: [],
})
export const is_wifi = (device) => device !== null && device !== undefined && device.type === WIFI
export const has_wifi = (state) => wifi_devices(state).length > 0
export const wifi_devices = (state) => state.devices.filter((device) => device.type === WIFI)
export const wired_devices = (state) => state.devices.filter((device) => device.type === ETHERNET)
export const vpn_profiles = (state) => state.profiles.filter((profile) => profile.is_vpn)
export const active_connection = (state) => {
  const connections = state.active_connections ?? []
  const primary = connections.find((connection) => connection.path === state.primary_connection)
  if (primary !== undefined && primary.state !== DEACTIVATED) return primary
  return connections.find((connection) => connection.state === ACTIVATED) ??
    connections.find((connection) => connection.state === ACTIVATING) ?? null
}
export const device_of_active = (state, connection) =>
  connection === null ? null : state.devices.find((device) => connection.devices.includes(device.path)) ?? null
export const is_vpn_connection = (connection) =>
  connection !== null && connection !== undefined &&
  (connection.vpn === true || VPN_TYPES.includes(connection.type))
const underlying_connection = (state) =>
  (state.active_connections ?? []).find(
    (connection) => !is_vpn_connection(connection) && connection.state === ACTIVATED &&
      (connection.devices ?? []).length > 0,
  ) ?? null
export const vpn_connection = (state) =>
  (state.active_connections ?? []).find((connection) =>
    is_vpn_connection(connection) && connection.state === ACTIVATED
  ) ?? null
export const active_vpn_connections = (state) =>
  (state.active_connections ?? []).filter((connection) =>
    is_vpn_connection(connection) && (connection.state === ACTIVATED || connection.state === ACTIVATING)
  )
export const display_connection = (state) => {
  const primary = active_connection(state)
  return !is_vpn_connection(primary) ? primary : underlying_connection(state) ?? primary
}
export const active_connection_for_device = (state, device) =>
  state.active_connections.find((connection) => connection.path === device.active_connection) ??
    state.active_connections.find((connection) => connection.devices.includes(device.path)) ?? null
export const access_point_of_active = (state, device) => {
  if (!is_wifi(device)) return null
  const path = device.wireless?.active_access_point
  return state.access_points.find((ap) => ap.path === path) ??
    state.access_points.find((ap) => ap.active && ap.device_path === device.path) ?? null
}
const prefers = (next, current) =>
  (next.active && !current.active) || (next.active === current.active && next.strength > current.strength)
export const visible_access_points = (state) => {
  const groups = new Map()
  for (const ap of state.access_points) {
    if (ap.ssid === '') continue
    const current = groups.get(ap.ssid)
    if (current === undefined || prefers(ap, current)) groups.set(ap.ssid, ap)
  }
  return [...groups.values()]
}
export const best_access_point = (state, ssid) =>
  state.access_points.filter((ap) => ap.ssid === ssid).reduce(
    (best, ap) => (best === null || prefers(ap, best) ? ap : best),
    null,
  )
export const profile_for = (state, ssid) =>
  state.profiles.find((profile) => profile.is_wifi && profile.ssid === ssid) ?? null
export const profile_by_uuid = (state, uuid) =>
  uuid === null || uuid === undefined ? null : state.profiles.find((profile) => profile.uuid === uuid) ?? null
export const signal_tone = (signal) => signal === null ? 'dim' : signal >= 60 ? 'good' : signal >= 30 ? 'warn' : 'bad'
export const signal_glyph = (signal) =>
  signal === null ? SIGNAL_GLYPHS[0] : SIGNAL_GLYPHS[Math.min(4, Math.floor(signal / 25))]
export const access_point_detail = (ap) => join(ap.security === 'open' ? 'open' : ap.security, ap.band)
export const profile_detail = (profile) =>
  join(key_mgmt_label(profile.key_mgmt), profile.autoconnect ? 'auto-connect' : 'manual')
const link_text = (connection, device, ap) => {
  const ip = connection.ip || device?.ip || ''
  if (is_wifi(device)) return join('Wi-Fi', ap?.ssid || connection.id, ap === null ? '' : `${ap.strength}%`, ip)
  if (is_vpn_connection(connection)) return join('VPN', connection.id || '', ip)
  return join('Wired', connection.id || device?.interface || '', ip)
}
export const describe = (state) => {
  if (!state.available) return state.error
  const connection = display_connection(state)
  if (connection === null) return 'No connection'
  const device = device_of_active(state, connection)
  const ap = access_point_of_active(state, device)
  const vpn = vpn_connection(state)
  const link = link_text(connection, device, ap)
  if (vpn === null || is_vpn_connection(connection)) return link
  return join(link, `VPN ${vpn.id || 'active'}`)
}
const with_vpn = (glyph, vpn) => (vpn ? `${glyph} 󰦝` : glyph)
export const element_of = (state) => {
  if (!state.available) return { text: '󰖪', tone: 'dim', title: describe(state), level: 0 }
  const connection = display_connection(state)
  if (connection === null) return { text: '󰖪', tone: 'warn', title: describe(state), level: 0 }
  const device = device_of_active(state, connection)
  const vpn = vpn_connection(state) !== null
  const tone = vpn ? 'accent' : 'good'
  if (is_vpn_connection(connection)) {
    return { text: '󰦝', tone, title: describe(state), level: 1 }
  }
  if (is_wifi(device)) {
    const signal = access_point_of_active(state, device)?.strength ?? 0
    return { text: with_vpn(signal_glyph(signal), vpn), tone, title: describe(state), level: signal / 100 }
  }
  return { text: with_vpn('󰈀', vpn), tone, title: describe(state), level: 1 }
}
