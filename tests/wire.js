// wire — packet builders and a socket-free client for the integration tests.

import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'

export const u16 = (value) => [value & 0xff, (value >>> 8) & 0xff]
export const u32 = (value) => [
  value & 0xff,
  (value >>> 8) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 24) & 0xff,
]
export const i16 = (value) => u16(value & 0xffff)

const pad_to_word = (bytes) => {
  const out = [...bytes]
  while (out.length % 4 !== 0) out.push(0)
  return out
}

export const request = (opcode, data, body = []) => {
  const bytes = Uint8Array.from(pad_to_word([opcode, data, ...u16(0), ...body]))
  new DataView(bytes.buffer).setUint16(2, bytes.length / 4, true)
  return bytes
}

export const big_request = (opcode, data, body = []) => {
  const units = pad_to_word(body)
  const words = (8 + units.length) / 4
  return Uint8Array.from([opcode, data, ...u16(0), ...u32(words), ...units])
}

export const truncated_big_request = (opcode, data, words) =>
  Uint8Array.from([opcode, data, ...u16(0), ...u32(words)])

export const setup_request = () =>
  Uint8Array.from([0x6c, 0, ...u16(11), ...u16(0), ...u16(0), ...u16(0), ...u16(0)])

export const open_client = () => {
  const state = create_state({ config: { noauth: true } })
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  const setup = take_output(client)
  return { state, client, setup }
}

export const send = (state, client, packet) => {
  receive(state, client, packet)
  return take_output(client)
}

export const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
