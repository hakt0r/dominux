const WIFI = '802-11-wireless'
const WIFI_SECURITY = '802-11-wireless-security'
const WIRED = '802-3-ethernet'
const AUTO4 = new Map([['method', { signature: 's', value: 'auto' }]])
const AUTO6 = new Map([['method', { signature: 's', value: 'auto' }]])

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
