import { assert, test } from 'test:runner'
import { concat, parse_event, u32, u32_at } from 'rt:x11/wire.js'
import { create_x_clipboard } from '../src/mesh/clipboard-x.js'

export const WINDOW = 0x500001
export const REQUESTOR = 0x600001
export const SELECTION_OWNER = 22
export const CONVERT_SELECTION = 24
export const CHANGE_PROPERTY = 18
export const DELETE_PROPERTY = 19
export const SEND_EVENT = 25
export const SELECT_INPUT = 2
export const GET_PROPERTY = 20

export const decoder = new TextDecoder()
export const encoder = new TextEncoder()
export const u32_values = (bytes) =>
  Array.from({ length: Math.floor(bytes.length / 4) }, (_, index) => u32_at(bytes, index * 4))

export const property_reply = ({ type = 0, format = 0, data = new Uint8Array(0), count = null } = {}) => {
  const unit = format === 32 ? 4 : format === 16 ? 2 : 1
  const items = count ?? Math.floor(data.length / unit)
  const padded = data.length + ((4 - (data.length & 3)) & 3)
  const header = new Uint8Array(32)
  header[0] = 1
  header[1] = format
  header.set(u32(type), 8)
  header.set(u32(items), 16)
  const out = new Uint8Array(32 + padded)
  out.set(header, 0)
  out.set(data, 32)
  return out
}

export const fake_connection = () => {
  const atoms = new Map()
  let next_atom = 0x100
  const sent = []
  const roundtrips = []
  const connection = {
    sent,
    roundtrips,
    property_reply: () => property_reply(),
    fail_send: null,
    fail_roundtrip: null,
    atom_of(name) {
      if (!atoms.has(name)) atoms.set(name, next_atom++)
      return atoms.get(name)
    },
    atom_id(name) {
      return atoms.get(name) ?? 0
    },
    async intern_atoms(names) {
      const out = {}
      for (const name of names) out[name] = connection.atom_of(name)
      return out
    },
    async send(packet) {
      if (connection.fail_send !== null) throw connection.fail_send
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      if (connection.fail_roundtrip !== null) throw connection.fail_roundtrip
      if (packet[0] === GET_PROPERTY) return connection.property_reply(packet)
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
    packets(opcode) {
      return sent.filter((packet) => packet[0] === opcode)
    },
    notifications() {
      return sent.filter((packet) => packet[0] === SEND_EVENT).map((packet) => {
        const event = parse_event(packet.subarray(12, 44))
        return { destination: u32_at(packet, 4), ...event }
      })
    },
  }
  return connection
}

export const change_property_fields = (packet) => {
  const format = packet[16]
  const count = u32_at(packet, 20)
  const unit = format === 32 ? 4 : format === 16 ? 2 : 1
  return {
    window: u32_at(packet, 4),
    property: u32_at(packet, 8),
    type: u32_at(packet, 12),
    format,
    count,
    data: packet.subarray(24, 24 + count * unit),
  }
}

export const selection_request = (connection, { requestor = REQUESTOR, selection, target, property, time = 7 }) => ({
  type: 30,
  time,
  owner: WINDOW,
  requestor,
  selection: connection.atom_id(selection),
  target: connection.atom_id(target),
  property,
})
