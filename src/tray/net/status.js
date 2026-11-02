const WIFI = 'wifi'
const LOOPBACK = 'loopback'
const UNAVAILABLE = 'unavailable'
const CONNECTED = 'connected'
const WIRED_TYPES = new Set(['ethernet', '802-3-ethernet'])
const OPEN_SECURITY = new Set(['', '--'])
const OFFLINE_TEXT = '󰖪'
const WIFI_TEXT = '󰖩'
const WIRED_TEXT = '󰈀'
const SIGNAL_GLYPHS = Object.freeze(['󰤯', '󰤟', '󰤢', '󰤥', '󰤨'])
const DEFAULT_MISSING = 'NetworkManager not running'
const GOOD_SIGNAL = 60
const WARN_SIGNAL = 30

const join = (...parts) => parts.filter((part) => part !== '' && part !== null && part !== undefined).join(' · ')
const is_wifi = (device) => device.type === WIFI
const is_uplink = (device) => device.state === CONNECTED && device.type !== LOOPBACK

const link_of = (type) => {
  if (type === WIFI) return 'wifi'
  if (WIRED_TYPES.has(type)) return 'wired'
  return 'other'
}

export const active_of = (devices) =>
  devices.find((device) => is_wifi(device) && is_uplink(device)) ?? devices.find(is_uplink) ?? null

const active_access_point = (access_points) => access_points.find((entry) => entry.in_use) ?? null

export const build_status = ({ devices = [], access_points = [], ip = '', error = null } = {}) => {
  const active = active_of(devices)
  const access_point = active !== null && is_wifi(active) ? active_access_point(access_points) : null
  return {
    available: true,
    devices,
    access_points,
    active,
    link: active === null ? 'none' : link_of(active.type),
    ssid: access_point?.ssid ?? '',
    signal: access_point?.signal ?? null,
    security: access_point?.security ?? '',
    band: access_point?.band ?? '',
    ip,
    error,
  }
}

export const missing_status = (error = DEFAULT_MISSING) => ({
  available: false,
  devices: [],
  access_points: [],
  active: null,
  link: 'none',
  ssid: '',
  signal: null,
  security: '',
  band: '',
  ip: '',
  error,
})

export const with_error = (status, error) => (error === null || error === '' ? status : { ...status, error })

export const is_open = (security) => OPEN_SECURITY.has(security)

export const wifi_radio_on = (status) => status.devices.some((device) => is_wifi(device) && device.state !== UNAVAILABLE)

export const signal_tone = (signal) => {
  if (signal === null) return 'dim'
  if (signal >= GOOD_SIGNAL) return 'good'
  if (signal >= WARN_SIGNAL) return 'warn'
  return 'bad'
}

export const access_point_detail = (access_point) =>
  join(is_open(access_point.security) ? 'open' : access_point.security, access_point.band)

const connection_name = (status) => status.ssid || status.active.connection || status.active.device

const wifi_line = (status) =>
  join('Wi-Fi', connection_name(status), status.signal === null ? '' : `${status.signal}%`, status.ip)

const wired_line = (status) => join('Wired', status.active.connection || status.active.device, status.ip)

export const describe = (status) => {
  if (!status.available) return status.error
  if (status.active === null) return 'No connection'
  return status.link === 'wifi' ? wifi_line(status) : wired_line(status)
}

export const signal_glyph = (signal) =>
  signal === null ? SIGNAL_GLYPHS[0] : SIGNAL_GLYPHS[Math.min(SIGNAL_GLYPHS.length - 1, Math.floor(signal / 25))]

export const element_of = (status) => {
  if (!status.available) return { text: OFFLINE_TEXT, tone: 'dim', title: describe(status) }
  if (status.active === null) return { text: OFFLINE_TEXT, tone: 'warn', title: describe(status) }
  if (status.link === 'wifi') return { text: `${WIFI_TEXT} ${status.signal ?? 0}`, tone: 'good', title: describe(status) }
  return { text: WIRED_TEXT, tone: 'good', title: describe(status) }
}
