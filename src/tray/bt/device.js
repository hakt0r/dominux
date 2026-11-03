// device — BlueZ property maps into the flat records the backend and menu use.
// A device's kind comes from its Icon, Class and UUIDs, never from an address.

const FALLBACK_GLYPH = '󰂯'
const OTHER = 'other'
const UPPER = (value) => String(value ?? '').toUpperCase()
const text = (value) => String(value ?? '').trim()
const list = (value) => (Array.isArray(value) ? value.map(text).filter((entry) => entry !== '') : [])
const integer = (value) => (Number.isInteger(value) ? value : null)
const flag = (value) => value === true

const TYPE_GLYPHS = Object.freeze({
  headset: '󰋋',
  speaker: '󰓃',
  keyboard: '󰌌',
  mouse: '󰍽',
  phone: '󰏲',
  computer: '󰟀',
  gamepad: '󰊴',
  [OTHER]: FALLBACK_GLYPH,
})

export const TYPE_LABELS = Object.freeze({
  headset: 'headset',
  speaker: 'speaker',
  keyboard: 'keyboard',
  mouse: 'mouse',
  phone: 'phone',
  computer: 'computer',
  gamepad: 'gamepad',
  [OTHER]: 'device',
})

const ICON_TYPES = Object.freeze([
  ['audio-headset', 'headset'],
  ['audio-headphones', 'headset'],
  ['audio-card', 'speaker'],
  ['audio-speakers', 'speaker'],
  ['input-keyboard', 'keyboard'],
  ['input-mouse', 'mouse'],
  ['input-gaming', 'gamepad'],
  ['phone', 'phone'],
  ['computer', 'computer'],
])

const UUID_TYPES = Object.freeze([
  ['00001108', 'headset'],
  ['0000111e', 'headset'],
  ['0000110b', 'speaker'],
  ['0000110a', 'speaker'],
  ['0000110d', 'speaker'],
  ['0000110f', 'gamepad'],
  ['00001112', 'phone'],
  ['00001203', 'phone'],
  ['00001812', 'keyboard'],
])

const icon_type = (icon) => {
  const match = ICON_TYPES.find(([prefix]) => icon === prefix || icon.startsWith(`${prefix}-`))
  return match === undefined ? null : match[1]
}

const uuid_type = (uuids) => {
  const match = UUID_TYPES.find(([prefix]) => uuids.some((uuid) => uuid.toLowerCase().startsWith(prefix)))
  return match === undefined ? null : match[1]
}

// Class of Device packs the major class at bits 8-12 and the minor at 2-7.
const class_type = (cod) => {
  const major = (cod >> 8) & 0x1f
  const minor = (cod >> 2) & 0x3f
  if (major === 0x01) return 'computer'
  if (major === 0x02) return 'phone'
  if (major === 0x07) return 'headset'
  if (major === 0x04) return minor === 0x01 || minor === 0x02 ? 'headset' : 'speaker'
  if (major !== 0x05) return null
  if (minor === 0x30) return 'keyboard'
  if (minor === 0x10) return 'keyboard'
  if (minor === 0x20) return 'mouse'
  if (minor === 0x04 || minor === 0x08) return 'gamepad'
  return null
}

export const device_type = ({ icon = '', class: cod = 0, uuids = [] }) =>
  icon_type(icon) ?? uuid_type(uuids) ?? class_type(Number(cod) || 0) ?? OTHER

const glyph_of = (kind) => TYPE_GLYPHS[kind] ?? FALLBACK_GLYPH

export const adapter_from = (path, props) => ({
  path,
  address: UPPER(props.Address),
  alias: text(props.Alias || props.Name || props.Address),
  powered: flag(props.Powered),
  discovering: flag(props.Discovering),
  discoverable: flag(props.Discoverable),
  pairable: flag(props.Pairable),
  uuids: list(props.UUIDs),
})

export const device_from = (path, props, battery = null, media_control = false) => {
  const record = {
    path,
    address: UPPER(props.Address),
    name: text(props.Alias || props.Name || props.Address),
    alias: text(props.Alias || props.Name || props.Address),
    icon: text(props.Icon),
    class: Number(props.Class) || 0,
    connected: flag(props.Connected),
    paired: flag(props.Paired),
    trusted: flag(props.Trusted),
    modalias: text(props.Modalias),
    rssi: integer(props.RSSI),
    tx_power: integer(props.TxPower),
    uuids: list(props.UUIDs),
    services_resolved: flag(props.ServicesResolved),
    adapter_path: text(props.Adapter),
    battery,
    media_control,
  }
  const type = device_type(record)
  return { ...record, type, glyph: glyph_of(type) }
}

const rank = (device) => (device.connected ? 0 : device.paired ? 1 : 2)
const signal_rank = (device) => device.rssi ?? -999

export const compare_devices = (a, b) =>
  rank(a) - rank(b) || signal_rank(b) - signal_rank(a) || a.name.localeCompare(b.name)

export const battery_tone = (battery) => (battery !== null && battery < 20 ? 'warn' : 'text')
