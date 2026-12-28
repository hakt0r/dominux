import { assert, test } from 'test:runner'
import { keycode_for_keysym, keymap_from_reply, keysym_for_keycode, MODIFIER_MASK } from '../src/mesh/keys.js'
import { create_injector } from '../src/mesh/inject.js'
import { create_input_forwarder } from '../src/mesh/input.js'
import { concat, u16, u32, u8 } from 'rt:x11/wire.js'

export const WINDOW = 'desktop-a/1/0x400001'
export const XID = 0x400001
export const ROOT = 0x7b
export const XI_MAJOR = 130
export const XTEST_MAJOR = 131
export const QUERY_EXTENSION = 98
export const GET_WINDOW_ATTRIBUTES = 3
export const GET_KEYBOARD_MAPPING = 101
export const XI_QUERY_VERSION = 47
export const XI_CHANGE_HIERARCHY = 43
export const XI_QUERY_DEVICE = 48
export const XI_WARP_POINTER = 41
export const XI_SET_FOCUS = 49
export const XTEST_FAKE_INPUT = 2
export const WARP_POINTER = 41
export const SET_INPUT_FOCUS = 42
export const GRAB_POINTER = 26
export const UNGRAB_POINTER = 27

export const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
export const u16_at = (bytes, offset) => view(bytes).getUint16(offset, true)
export const u32_at = (bytes, offset) => view(bytes).getUint32(offset, true)

export const keymap_reply = () => {
  const values = [0x61, 0x41, 0x62, 0x42, 0x63, 0x43, 0x64, 0x44]
  const header = new Uint8Array(32)
  header[0] = 1
  header[1] = 2
  return concat([header, ...values.map((value) => u32(value))])
}

export const device_bytes = (name, id, use, attachment) => {
  const encoded = new TextEncoder().encode(name)
  const padding = new Uint8Array((4 - (encoded.length & 3)) & 3)
  return concat([
    u16(id),
    u16(use),
    u16(attachment),
    u16(0),
    u16(encoded.length),
    u8(1),
    u8(0),
    encoded,
    padding,
  ])
}

export const devices_reply = (devices) => {
  const header = new Uint8Array(32)
  header[0] = 1
  header.set(u16(devices.length), 8)
  return concat([
    header,
    ...devices.map((entry) => device_bytes(entry.name, entry.id, entry.use, entry.attachment ?? 0)),
  ])
}

export const extension_reply = (name, xtest = true) => {
  const header = new Uint8Array(32)
  header[0] = 1
  if (name === 'XInputExtension') {
    header[8] = 1
    header[9] = XI_MAJOR
  }
  if (name === 'XTEST' && xtest === true) {
    header[8] = 1
    header[9] = XTEST_MAJOR
  }
  return header
}

export const fake_inject_connection = ({
  xtest = true,
  master = true,
  dead_window = false,
  fail_send = null,
  fail_roundtrip = null,
} = {}) => {
  const sent = []
  const roundtrips = []
  const devices = []
  if (master) {
    devices.push({ name: 'Virtual core pointer', id: 2, use: 1, attachment: 3 })
    devices.push({ name: 'Virtual core keyboard', id: 3, use: 2, attachment: 2 })
  }
  const connection = {
    sent,
    roundtrips,
    fail_send,
    fail_roundtrip,
    async send(packet) {
      if (connection.fail_send !== null) throw connection.fail_send
      sent.push(packet)
      if (packet[0] === XI_MAJOR && packet[1] === XI_CHANGE_HIERARCHY) {
        const name_length = u16_at(packet, 12)
        const name = new TextDecoder().decode(packet.subarray(16, 16 + name_length))
        if (master) {
          devices.push({ name, id: 10, use: 1, attachment: 11 })
          devices.push({ name, id: 11, use: 2, attachment: 10 })
        }
        return null
      }
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      if (connection.fail_roundtrip !== null && connection.fail_roundtrip(packet) === true) {
        throw new Error('roundtrip failed')
      }
      const opcode = packet[0]
      if (opcode === QUERY_EXTENSION) {
        const length = u16_at(packet, 4)
        const name = new TextDecoder().decode(packet.subarray(8, 8 + length))
        return extension_reply(name, xtest)
      }
      if (opcode === XI_MAJOR) {
        if (packet[1] === XI_QUERY_VERSION) {
          const reply = new Uint8Array(32)
          reply[0] = 1
          reply.set(u16(2), 8)
          reply.set(u16(4), 10)
          return reply
        }
        if (packet[1] === XI_QUERY_DEVICE) return devices_reply(devices)
      }
      if (opcode === GET_WINDOW_ATTRIBUTES) {
        if (dead_window) return Uint8Array.of(0)
        const reply = new Uint8Array(44)
        reply[0] = 1
        reply[26] = 2
        return reply
      }
      if (opcode === GET_KEYBOARD_MAPPING) return keymap_reply()
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
    packets(opcode, minor = null) {
      return [...sent, ...roundtrips].filter((packet) =>
        packet[0] === opcode && (minor === null || packet[1] === minor)
      )
    },
  }
  return connection
}

export const fake_forward_connection = ({ status = 0, pump_events = [] } = {}) => {
  const sent = []
  const roundtrips = []
  return {
    sent,
    roundtrips,
    async send(packet) {
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      const reply = new Uint8Array(32)
      reply[0] = 1
      reply[1] = status
      return reply
    },
    async pump() {
      return pump_events
    },
    packets(opcode) {
      return [...sent, ...roundtrips].filter((packet) => packet[0] === opcode)
    },
  }
}

export const forwarder_keymap = () => keymap_from_reply(keymap_reply(), 8)
