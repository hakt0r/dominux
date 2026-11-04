import { parse_cidr } from './address.js'

const WIFI = '802-11-wireless'
const WIFI_SECURITY = '802-11-wireless-security'
const WIRED = '802-3-ethernet'
const AUTO4 = new Map([['method', { signature: 's', value: 'auto' }]])
const AUTO6 = new Map([['method', { signature: 's', value: 'auto' }]])
const IPV4_METHODS = new Set(['auto', 'manual', 'disabled'])
const IPV6_METHODS = new Set(['auto', 'manual', 'disabled', 'ignore'])
const DEFAULT_PREFIX = Object.freeze({ ipv4: 24, ipv6: 64 })

const variant = (signature, value) => ({ signature, value })
const setting = (rows) => new Map(rows.map(([key, signature, value]) => [key, variant(signature, value)]))

const connection_settings = (id, uuid, type, autoconnect) =>
  setting([
    ['id', 's', id],
    ['uuid', 's', uuid],
    ['type', 's', type],
    ['autoconnect', 'b', autoconnect],
  ])

export const build_wifi_settings = ({ ssid, name, uuid, security = null, psk = '', autoconnect = true }) => {
  const wireless = new Map([
    ['ssid', variant('ay', ssid)],
    ['mode', variant('s', 'infrastructure')],
  ])
  if (security !== null) wireless.set('security', variant('s', WIFI_SECURITY))
  const settings = new Map([
    ['connection', connection_settings(name, uuid, WIFI, autoconnect)],
    [WIFI, wireless],
    ['ipv4', AUTO4],
    ['ipv6', AUTO6],
  ])
  if (security !== null) settings.set(WIFI_SECURITY, security_settings(security, psk))
  return settings
}

export const build_wired_settings = ({ id, uuid, autoconnect = true }) =>
  new Map([
    ['connection', connection_settings(id, uuid, WIRED, autoconnect)],
    [WIRED, new Map()],
    ['ipv4', AUTO4],
    ['ipv6', AUTO6],
  ])

const security_settings = (kind, psk) => {
  if (kind === 'wep') return wep_settings(psk)
  if (kind === 'wpa3' || kind === 'wpa2wpa3') return sae_settings(kind, psk)
  return psk_settings(kind, psk)
}

const psk_settings = (kind, psk) =>
  setting([
    ['key-mgmt', 's', 'wpa-psk'],
    ['psk', 's', psk],
    ['proto', 'as', [kind === 'wpa' ? 'wpa' : 'rsn']],
    ['pairwise', 'as', kind === 'wpa' ? ['tkip', 'ccmp'] : ['ccmp']],
    ['group', 'as', kind === 'wpa' ? ['tkip', 'ccmp'] : ['ccmp']],
  ])

const sae_settings = (kind, psk) =>
  setting([
    ['key-mgmt', 's', 'sae'],
    ['psk', 's', psk],
    ['proto', 'as', ['rsn']],
    ['pairwise', 'as', ['ccmp']],
    ['group', 'as', ['ccmp']],
    ['pmf', 's', kind === 'wpa3' ? 'required' : 'optional'],
  ])

const wep_settings = (psk) =>
  setting([
    ['key-mgmt', 's', 'none'],
    ['wep-key0', 's', psk],
    ['wep-key-type', 'u', 2],
    ['wep-tx-keyidx', 'u', 0],
    ['auth-alg', 's', 'open'],
  ])

export const patch_autoconnect = (raw, enabled) => {
  const outer = new Map(raw instanceof Map ? raw : [])
  const connection = new Map(outer.get('connection') instanceof Map ? outer.get('connection') : [])
  connection.set('autoconnect', variant('b', enabled))
  outer.set('connection', connection)
  return outer
}

const address_data = (address) =>
  new Map([
    ['address', variant('s', address.address)],
    ['prefix', variant('u', address.prefix)],
  ])

const dns_list = (value) => String(value ?? '').split(/[\s,]+/).filter((entry) => entry !== '')

export const family_settings = (family, { method, address, gateway, dns } = {}) => {
  const methods = family === 'ipv6' ? IPV6_METHODS : IPV4_METHODS
  const selected = methods.has(method) ? method : 'auto'
  const section = new Map([['method', variant('s', selected)]])
  if (selected !== 'manual') return section
  const parsed = parse_cidr(address, DEFAULT_PREFIX[family])
  if (parsed !== null) section.set('address-data', variant('aa{sv}', [address_data(parsed)]))
  const gateway_text = String(gateway ?? '').trim()
  if (gateway_text !== '') section.set('gateway', variant('s', gateway_text))
  const servers = dns_list(dns)
  if (servers.length > 0) section.set('dns', variant('as', servers))
  return section
}

const ADDRESS_KEYS = Object.freeze(['address-data', 'addresses', 'gateway', 'dns'])
const method_of = (section) => section.get('method')?.value

const merge_family = (raw, overlay) => {
  const section = new Map(raw instanceof Map ? raw : [])
  const next = method_of(overlay)
  if (next !== undefined && next !== 'manual' && next !== method_of(section)) {
    for (const key of ADDRESS_KEYS) section.delete(key)
  }
  for (const [key, value] of overlay) section.set(key, value)
  return section
}

export const patch_settings = (raw, { name = null, autoconnect = null, ipv4 = null, ipv6 = null }) => {
  const outer = new Map(raw instanceof Map ? raw : [])
  const connection = new Map(outer.get('connection') instanceof Map ? outer.get('connection') : [])
  if (name !== null) connection.set('id', variant('s', name))
  if (autoconnect !== null) connection.set('autoconnect', variant('b', autoconnect))
  outer.set('connection', connection)
  if (ipv4 !== null) outer.set('ipv4', merge_family(outer.get('ipv4'), ipv4))
  if (ipv6 !== null) outer.set('ipv6', merge_family(outer.get('ipv6'), ipv6))
  return outer
}

export const new_uuid = () => {
  const source = globalThis.crypto
  if (source && typeof source.randomUUID === 'function') return source.randomUUID()
  const bytes = new Uint8Array(16)
  fill_random(source, bytes)
  return format_uuid(bytes)
}

const fill_random = (source, bytes) => {
  if (source && typeof source.getRandomValues === 'function') return source.getRandomValues(bytes)
  for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256)
  return bytes
}

const format_uuid = (bytes) => {
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
