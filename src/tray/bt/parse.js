// parse — bluetoothctl's plain-text output into small records. No processes,
// no state: every function here is a pure text-to-value transform.

const CONTROLLER_LINE = /^Controller\s+([0-9a-f:]{17})/im
const DEVICE_LINE = /^Device\s+([0-9a-f:]{17})\s*(.*)$/im
const FIELD_LINE = /^\s*([A-Za-z][A-Za-z ]*?):\s?(.*)$/
const BATTERY_PAREN = /\((\d+)\)/
const BATTERY_HEX = /^0x([0-9a-f]+)/i
const BATTERY_DECIMAL = /^(\d+)/

export const normalize_address = (value) => String(value ?? '').trim().toUpperCase()

const fields_of = (text) => {
  const fields = {}
  for (const line of String(text ?? '').split('\n')) {
    const match = line.match(FIELD_LINE)
    if (match !== null) fields[match[1].trim().toLowerCase()] = match[2].trim()
  }
  return fields
}

const flag_of = (value) => (value === 'yes' ? true : value === 'no' ? false : null)

const clamp_battery = (value) => (Number.isInteger(value) && value >= 0 && value <= 100 ? value : null)

export const parse_battery = (value) => {
  const text = String(value ?? '').trim()
  const parenthesized = text.match(BATTERY_PAREN)
  if (parenthesized !== null) return clamp_battery(Number(parenthesized[1]))
  const hex = text.match(BATTERY_HEX)
  if (hex !== null) return clamp_battery(parseInt(hex[1], 16))
  const decimal = text.match(BATTERY_DECIMAL)
  return decimal === null ? null : clamp_battery(Number(decimal[1]))
}

export const parse_show = (text) => {
  const fields = fields_of(text)
  const header = String(text ?? '').match(CONTROLLER_LINE)
  const address = header === null ? '' : normalize_address(header[1])
  if (address === '' && fields.powered === undefined) return null
  return {
    address,
    alias: fields.alias ?? fields.name ?? '',
    powered: flag_of(fields.powered) === true,
    discovering: flag_of(fields.discovering) === true,
  }
}

export const parse_devices = (text) =>
  String(text ?? '')
    .split('\n')
    .map((line) => line.match(DEVICE_LINE))
    .filter((match) => match !== null)
    .map((match) => ({ address: normalize_address(match[1]), name: match[2].trim() }))

export const parse_info = (text) => {
  const fields = fields_of(text)
  const header = String(text ?? '').match(DEVICE_LINE)
  return {
    address: header === null ? null : normalize_address(header[1]),
    name: fields.name ?? fields.alias ?? '',
    icon: fields.icon ?? '',
    connected: flag_of(fields.connected) === true,
    paired: flag_of(fields.paired),
    battery: parse_battery(fields['battery percentage']),
  }
}

