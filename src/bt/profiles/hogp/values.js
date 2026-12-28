import { read_u16le } from '../att/bytes.js'

export const HID_REPORT_TYPE = Object.freeze({ INPUT: 1, OUTPUT: 2, FEATURE: 3 })
export const HID_PROTOCOL = Object.freeze({ BOOT: 0, REPORT: 1 })

const fail = (message) => new Error(`hogp: ${message}`)

export const parse_report_reference = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 2) return fail('short report reference')
  const report_id = bytes[0]
  const report_type = bytes[1]
  if (report_type < 1 || report_type > 3) return fail('invalid report type')
  return { report_id, report_type }
}

export const parse_hid_information = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return fail('short HID information')
  const flags = bytes[3]
  return {
    bcd_hid: read_u16le(bytes, 0),
    country_code: bytes[2],
    flags,
    remote_wake: (flags & 0x01) !== 0,
    normally_connectable: (flags & 0x02) !== 0,
  }
}

export const parse_battery_level = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 1) return fail('short battery level')
  return bytes[0]
}

export const parse_pnp_id = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 7) return fail('short PnP ID')
  return {
    vendor_id_source: bytes[0],
    vendor_id: read_u16le(bytes, 1),
    product_id: read_u16le(bytes, 3),
    product_version: read_u16le(bytes, 5),
  }
}

export const valid_battery_level = (value) =>
  Number.isInteger(value) && value >= 0 && value <= 100 ? value : null
