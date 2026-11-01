const FIELD_SEPARATOR = ':'
const ESCAPE = '\\'
const ACTIVE = '*'
const MAX_SIGNAL = 100

const clamp_signal = (value) => {
  const signal = Number.parseInt(value, 10)
  return Number.isFinite(signal) ? Math.max(0, Math.min(MAX_SIGNAL, signal)) : 0
}

const lines_of = (text) =>
  String(text ?? '')
    .split('\n')
    .filter((line) => line.trim() !== '')

// nmcli terse mode escapes a colon inside a value as `\:`; a split on plain
// colons would corrupt SSIDs, so unescape while scanning.
export const split_terse = (line) => {
  const fields = []
  let value = ''
  for (let index = 0; index < line.length; index++) {
    const character = line[index]
    if (character === ESCAPE && index + 1 < line.length) {
      value += line[++index]
      continue
    }
    if (character === FIELD_SEPARATOR) {
      fields.push(value)
      value = ''
      continue
    }
    value += character
  }
  fields.push(value)
  return fields
}

export const parse_devices = (text) =>
  lines_of(text)
    .map(split_terse)
    .filter((fields) => fields.length >= 4 && fields[0] !== '' && fields[1] !== '')
    .map(([device, type, state, connection]) => ({ device, type, state, connection }))

const band_of = (frequency) => {
  const mhz = Number.parseFloat(frequency)
  if (!Number.isFinite(mhz) || mhz <= 0) return ''
  if (mhz < 3000) return '2.4 GHz'
  if (mhz < 5925) return '5 GHz'
  return '6 GHz'
}

export const parse_wifi = (text) =>
  lines_of(text)
    .map(split_terse)
    .filter((fields) => fields.length >= 4)
    .map(([in_use, ssid, signal, security, frequency]) => ({
      in_use: in_use.trim() === ACTIVE,
      ssid,
      signal: clamp_signal(signal),
      security: security.trim(),
      band: band_of(frequency),
    }))
    .filter((entry) => entry.ssid !== '')

export const parse_address = (text) => {
  for (const line of lines_of(text)) {
    const [field, value] = split_terse(line)
    if (typeof value === 'string' && value !== '' && field.startsWith('IP4.ADDRESS')) return value.split('/')[0]
  }
  return ''
}
