import { format_bdaddr } from './events.js'
import { EMPTY } from '../bytes.js'
const DECODER = new TextDecoder()
const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const text_at = (bytes, offset, length) => {
  if (bytes.length < offset + length) return null
  return DECODER.decode(bytes.subarray(offset, offset + length)).replace(/\0+$/, '')
}
export const decode_read_version = (data = EMPTY) => {
  if (!(data instanceof Uint8Array) || data.length < 3) return new Error('mgmt: truncated read_version reply')
  return { version: data[0], revision: view_of(data).getUint16(1, true) }
}
export const decode_read_commands = (data = EMPTY) =>
  data instanceof Uint8Array ? { bitmap: data } : new Error('mgmt: read_commands reply must be bytes')
export const decode_read_index_list = (data = EMPTY) => {
  if (!(data instanceof Uint8Array) || data.length < 2) return new Error('mgmt: truncated read_index_list reply')
  const view = view_of(data)
  const count = view.getUint16(0, true)
  if (data.length < 2 + count * 2) return new Error('mgmt: truncated read_index_list indexes')
  const indexes = []
  for (let index = 0; index < count; index++) indexes.push(view.getUint16(2 + index * 2, true))
  return indexes
}
export const decode_read_info = (data = EMPTY) => {
  if (!(data instanceof Uint8Array) || data.length < 280) return new Error('mgmt: truncated read_info reply')
  const view = view_of(data)
  const address = format_bdaddr(data.subarray(0, 6))
  if (address instanceof Error) return address
  const name = text_at(data, 20, 249)
  if (name === null) return new Error('mgmt: truncated read_info name')
  const short_name = text_at(data, 269, 11)
  if (short_name === null) return new Error('mgmt: truncated read_info short_name')
  return {
    address,
    version: data[6],
    manufacturer: view.getUint16(7, true),
    supported_settings: view.getUint32(9, true),
    current_settings: view.getUint32(13, true),
    device_class: data[17] | (data[18] << 8) | (data[19] << 16),
    name,
    short_name,
  }
}
