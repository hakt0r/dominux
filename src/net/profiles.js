import { unwrap_variant as unwrap, variant } from '../tray/value.js'
const WIRED_TYPES = new Set(['802-3-ethernet', 'ethernet'])
const WIFI = '802-11-wireless'
export const WIFI_SECURITY = '802-11-wireless-security'
const AGENT_OWNED = 1
const text = (value) => String(value ?? '')
const as_map = (value) => (value instanceof Map ? value : new Map())
const section = (settings, name) => {
  const outer = as_map(settings)
  return as_map(outer.get(name))
}
const field = (settings, name, key) => unwrap(section(settings, name).get(key))
const list_of = (value) => (Array.isArray(value) ? value.map(String) : [])
export const parse_connection = (path, settings) => {
  const outer = as_map(settings)
  if (outer.size === 0) return null
  const type = text(field(outer, 'connection', 'type'))
  const key_mgmt = text(field(outer, WIFI_SECURITY, 'key-mgmt'))
  const psk_flags = Number(field(outer, WIFI_SECURITY, 'psk-flags') ?? 0)
  return {
    path,
    raw: outer,
    id: text(field(outer, 'connection', 'id')),
    uuid: text(field(outer, 'connection', 'uuid')),
    type,
    autoconnect: field(outer, 'connection', 'autoconnect') !== false,
    permissions: list_of(field(outer, 'connection', 'permissions')),
    is_wired: WIRED_TYPES.has(type),
    is_wifi: type === WIFI,
    key_mgmt,
    psk: text(field(outer, WIFI_SECURITY, 'psk')),
    psk_flags,
    agent_owned_psk: (psk_flags & AGENT_OWNED) !== 0,
  }
}
export const store_psk = (settings, psk) => {
  const outer = new Map(as_map(settings))
  const security = new Map(section(outer, WIFI_SECURITY))
  security.set('psk', variant('s', psk))
  security.set('psk-flags', variant('u', 0))
  outer.set(WIFI_SECURITY, security)
  return outer
}
export const merge_secrets = (settings, secrets) => {
  const outer = new Map(as_map(settings))
  for (const [name, value] of as_map(secrets)) {
    const incoming = as_map(value)
    if (incoming.size === 0) continue
    const merged = new Map(section(outer, name))
    for (const [key, entry] of incoming) merged.set(key, entry)
    outer.set(name, merged)
  }
  const psk = text(field(outer, WIFI_SECURITY, 'psk'))
  if (psk !== '') {
    const security = new Map(section(outer, WIFI_SECURITY))
    security.set('psk-flags', variant('u', 0))
    outer.set(WIFI_SECURITY, security)
  }
  return outer
}
export const clear_permissions = (settings) => {
  const outer = new Map(as_map(settings))
  const connection = new Map(section(outer, 'connection'))
  connection.delete('permissions')
  outer.set('connection', connection)
  return outer
}
const USER_PERMISSION = /^user:(.+)$/
export const permission_allowed = (permissions, identity = {}) => {
  const entries = list_of(permissions)
  if (entries.length === 0) return true
  if (Number(identity?.uid) === 0) return true
  const name = text(identity?.user)
  const uid = identity?.uid === null || identity?.uid === undefined ? '' : String(identity.uid)
  return entries.some((entry) => {
    const match = USER_PERMISSION.exec(entry)
    if (match === null) return false
    const user = match[1]
    return (name !== '' && user === name) || (uid !== '' && user === uid)
  })
}
const rank = (profile) => (profile.is_wired ? 0 : 1)
export const candidate_profiles = (profiles) =>
  profiles.filter((profile) => (profile.is_wired || profile.is_wifi) && profile.autoconnect !== false)
    .sort((left, right) => rank(left) - rank(right))
