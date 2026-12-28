import { format_bdaddr } from './mgmt/events.js'

export const AD_TYPE = Object.freeze({
  FLAGS: 0x01,
  UUID16_INCOMPLETE: 0x02,
  UUID16_COMPLETE: 0x03,
  UUID32_INCOMPLETE: 0x04,
  UUID32_COMPLETE: 0x05,
  UUID128_INCOMPLETE: 0x06,
  UUID128_COMPLETE: 0x07,
  SHORT_NAME: 0x08,
  COMPLETE_NAME: 0x09,
  TX_POWER: 0x0a,
  CLASS_OF_DEVICE: 0x0d,
  SERVICE_DATA_16: 0x16,
  APPEARANCE: 0x19,
  LE_ADDRESS: 0x1b,
  SERVICE_DATA_32: 0x20,
  SERVICE_DATA_128: 0x21,
  MANUFACTURER: 0xff,
})

const DECODER = new TextDecoder()
const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb'

const as_hex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')

const uuid_short = (value) => `${value.toString(16).padStart(8, '0')}${BASE_SUFFIX}`

const uuid16_at = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8)

const uuid32_at = (bytes, offset) =>
  (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0

const uuid128_at = (bytes, offset) => {
  const raw = as_hex(bytes.slice(offset, offset + 16).reverse())
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}`
}

const truncated = (type, size) => new Error(`eir: type 0x${type.toString(16)} needs at least ${size} bytes`)

const read_text = (data) => DECODER.decode(data).replace(/\0+$/, '')

const apply_uuid_list = (result, type, data, size, push) => {
  if (data.length === 0 || data.length % size !== 0) return truncated(type, size)
  for (let offset = 0; offset < data.length; offset += size) push(result, offset, data)
  return null
}

const apply_element = (result, type, data) => {
  switch (type) {
    case AD_TYPE.FLAGS:
      if (data.length < 1) return truncated(type, 1)
      result.flags = data[0]
      return null
    case AD_TYPE.SHORT_NAME:
      result.name_short = read_text(data)
      return null
    case AD_TYPE.COMPLETE_NAME:
      result.name_complete = read_text(data)
      return null
    case AD_TYPE.TX_POWER:
      if (data.length < 1) return truncated(type, 1)
      result.tx_power = data[0] < 0x80 ? data[0] : data[0] - 0x100
      return null
    case AD_TYPE.CLASS_OF_DEVICE:
      if (data.length < 3) return truncated(type, 3)
      result.device_class = data[0] | (data[1] << 8) | (data[2] << 16)
      return null
    case AD_TYPE.UUID16_INCOMPLETE:
    case AD_TYPE.UUID16_COMPLETE:
      return apply_uuid_list(result, type, data, 2, (out, at, bytes) => {
        out.uuids16.push(uuid_short(uuid16_at(bytes, at)))
      })
    case AD_TYPE.UUID32_INCOMPLETE:
    case AD_TYPE.UUID32_COMPLETE:
      return apply_uuid_list(result, type, data, 4, (out, at, bytes) => {
        out.uuids32.push(uuid_short(uuid32_at(bytes, at)))
      })
    case AD_TYPE.UUID128_INCOMPLETE:
    case AD_TYPE.UUID128_COMPLETE:
      return apply_uuid_list(result, type, data, 16, (out, at, bytes) => {
        out.uuids128.push(uuid128_at(bytes, at))
      })
    case AD_TYPE.MANUFACTURER:
      if (data.length < 2) return truncated(type, 2)
      result.manufacturer_data.push({ id: data[0] | (data[1] << 8), data: data.slice(2) })
      return null
    case AD_TYPE.SERVICE_DATA_16:
      if (data.length < 2) return truncated(type, 2)
      result.service_data.push({ uuid: uuid_short(uuid16_at(data, 0)), data: data.slice(2) })
      return null
    case AD_TYPE.SERVICE_DATA_32:
      if (data.length < 4) return truncated(type, 4)
      result.service_data.push({ uuid: uuid_short(uuid32_at(data, 0)), data: data.slice(4) })
      return null
    case AD_TYPE.SERVICE_DATA_128:
      if (data.length < 16) return truncated(type, 16)
      result.service_data.push({ uuid: uuid128_at(data, 0), data: data.slice(16) })
      return null
    case AD_TYPE.APPEARANCE:
      if (data.length < 2) return truncated(type, 2)
      result.appearance = data[0] | (data[1] << 8)
      return null
    case AD_TYPE.LE_ADDRESS: {
      if (data.length < 7) return truncated(type, 7)
      const address = format_bdaddr(data.slice(0, 6))
      if (address instanceof Error) return address
      result.le_address = { address, address_type: data[6] }
      return null
    }
    default:
      result.unknown.push({ type, data })
      return null
  }
}

const empty_record = () => ({
  flags: null,
  name_complete: null,
  name_short: null,
  name: null,
  tx_power: null,
  device_class: null,
  uuids16: [],
  uuids32: [],
  uuids128: [],
  manufacturer_data: [],
  service_data: [],
  appearance: null,
  le_address: null,
  unknown: [],
})

export const parse_eir = (bytes) => {
  if (!(bytes instanceof Uint8Array)) return new Error('eir: expected a Uint8Array')
  const result = empty_record()
  let offset = 0
  while (offset < bytes.length) {
    const length = bytes[offset]
    if (length === 0) break
    const end = offset + 1 + length
    if (end > bytes.length) return new Error('eir: truncated element')
    const type = bytes[offset + 1]
    const data = bytes.slice(offset + 2, end)
    const failure = apply_element(result, type, data)
    if (failure instanceof Error) return failure
    offset = end
  }
  result.name = result.name_complete ?? result.name_short
  return result
}
