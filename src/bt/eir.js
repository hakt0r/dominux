import { format_bdaddr } from './mgmt/events.js'
export const AD_TYPE = Object.freeze({ FLAGS: 0x01, UUID16_INCOMPLETE: 0x02, UUID16_COMPLETE: 0x03, UUID32_INCOMPLETE: 0x04, UUID32_COMPLETE: 0x05, UUID128_INCOMPLETE: 0x06, UUID128_COMPLETE: 0x07, SHORT_NAME: 0x08,
  COMPLETE_NAME: 0x09, TX_POWER: 0x0a, CLASS_OF_DEVICE: 0x0d, SERVICE_DATA_16: 0x16,
  APPEARANCE: 0x19, LE_ADDRESS: 0x1b, SERVICE_DATA_32: 0x20, SERVICE_DATA_128: 0x21, MANUFACTURER: 0xff, })
const DECODER = new TextDecoder()
const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb'
const as_hex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
const uuid_short = (value) => `${value.toString(16).padStart(8, '0')}${BASE_SUFFIX}`
const uuid16_at = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8)
const uuid32_at = (bytes, offset) => (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
const uuid128_at = (bytes, offset) => { const raw = as_hex(bytes.slice(offset, offset + 16).reverse())
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20)}` }
const truncated = (type, size) => new Error(`eir: type 0x${type.toString(16)} needs at least ${size} bytes`)
const read_text = (data) => DECODER.decode(data).replace(/\0+$/, '')
const uuid_list = (field, size, decode) => (result, type, data) => { if (data.length === 0 || data.length % size !== 0) return truncated(type, size)
  for (let offset = 0; offset < data.length; offset += size) result[field].push(decode(data, offset))
  return null }
const fixed = (type, size, parse) => (result, _type, data) => { if (data.length < size) return truncated(type, size)
  parse(result, data)
  return null }
const ELEMENTS = { [AD_TYPE.FLAGS]: fixed(AD_TYPE.FLAGS, 1, (r, data) => { r.flags = data[0] }), [AD_TYPE.SHORT_NAME]: (r, _, data) => { r.name_short = read_text(data); return null },
  [AD_TYPE.COMPLETE_NAME]: (r, _, data) => { r.name_complete = read_text(data); return null },
  [AD_TYPE.TX_POWER]: fixed(AD_TYPE.TX_POWER, 1, (r, data) => { r.tx_power = data[0] < 0x80 ? data[0] : data[0] - 0x100 }),
  [AD_TYPE.CLASS_OF_DEVICE]: fixed(AD_TYPE.CLASS_OF_DEVICE, 3, (r, d) => { r.device_class = d[0] | (d[1] << 8) | (d[2] << 16) }),
  [AD_TYPE.UUID16_INCOMPLETE]: uuid_list('uuids16', 2, (d, at) => uuid_short(uuid16_at(d, at))),
  [AD_TYPE.UUID16_COMPLETE]: uuid_list('uuids16', 2, (d, at) => uuid_short(uuid16_at(d, at))),
  [AD_TYPE.UUID32_INCOMPLETE]: uuid_list('uuids32', 4, (d, at) => uuid_short(uuid32_at(d, at))),
  [AD_TYPE.UUID32_COMPLETE]: uuid_list('uuids32', 4, (d, at) => uuid_short(uuid32_at(d, at))),
  [AD_TYPE.UUID128_INCOMPLETE]: uuid_list('uuids128', 16, (d, at) => uuid128_at(d, at)),
  [AD_TYPE.UUID128_COMPLETE]: uuid_list('uuids128', 16, (d, at) => uuid128_at(d, at)),
  [AD_TYPE.MANUFACTURER]: fixed(AD_TYPE.MANUFACTURER, 2, (r, d) => { r.manufacturer_data.push({ id: d[0] | (d[1] << 8), data: d.slice(2) }) }),
  [AD_TYPE.SERVICE_DATA_16]: fixed(AD_TYPE.SERVICE_DATA_16, 2, (r, d) => { r.service_data.push({ uuid: uuid_short(uuid16_at(d, 0)), data: d.slice(2) }) }),
  [AD_TYPE.SERVICE_DATA_32]: fixed(AD_TYPE.SERVICE_DATA_32, 4, (r, d) => { r.service_data.push({ uuid: uuid_short(uuid32_at(d, 0)), data: d.slice(4) }) }),
  [AD_TYPE.SERVICE_DATA_128]: fixed(AD_TYPE.SERVICE_DATA_128, 16, (r, d) => { r.service_data.push({ uuid: uuid128_at(d, 0), data: d.slice(16) }) }),
  [AD_TYPE.APPEARANCE]: fixed(AD_TYPE.APPEARANCE, 2, (r, d) => { r.appearance = d[0] | (d[1] << 8) }), [AD_TYPE.LE_ADDRESS]: (r, type, d) => { if (d.length < 7) return truncated(type, 7)
    const address = format_bdaddr(d.slice(0, 6))
    if (address instanceof Error) return address
    r.le_address = { address, address_type: d[6] }
    return null }, }
const apply_element = (result, type, data) => { const handler = ELEMENTS[type]
  if (handler === undefined) { result.unknown.push({ type, data })
    return null }
  return handler(result, type, data) }
const empty_record = () => ({ flags: null, name_complete: null, name_short: null, name: null, tx_power: null, device_class: null, uuids16: [], uuids32: [], uuids128: [], manufacturer_data: [], service_data: [], appearance: null, le_address: null, unknown: [],
})
export const parse_eir = (bytes) => { if (!(bytes instanceof Uint8Array)) return new Error('eir: expected a Uint8Array')
  const result = empty_record()
  let offset = 0
  while (offset < bytes.length) { const length = bytes[offset]
    if (length === 0) break
    const end = offset + 1 + length
    if (end > bytes.length) return new Error('eir: truncated element')
    const failure = apply_element(result, bytes[offset + 1], bytes.slice(offset + 2, end))
    if (failure instanceof Error) return failure
    offset = end }
  result.name = result.name_complete ?? result.name_short
  return result }
