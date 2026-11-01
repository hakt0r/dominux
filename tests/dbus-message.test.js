import { test, assert } from 'test:runner'
import { build_message, message_length, parse_message } from '../src/dbus/message.js'

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')

const from_hex = (text) => Uint8Array.from(text.trim().split(/\s+/).map((part) => parseInt(part, 16)))

const hand_signal = () => {
  const out = new Uint8Array(76)
  const view = new DataView(out.buffer)
  const put = (at, ...bytes) => out.set(bytes, at)
  put(0, 0x42, 0x04, 0x00, 0x01)
  view.setUint32(4, 4, false)
  view.setUint32(8, 9, false)
  view.setUint32(12, 55, false)
  put(16, 0x01, 0x01, 0x6f, 0x00)
  view.setUint32(20, 2, false)
  put(24, 0x2f, 0x73, 0x00)
  put(32, 0x02, 0x01, 0x73, 0x00)
  view.setUint32(36, 3, false)
  put(40, 0x61, 0x2e, 0x62, 0x00)
  put(48, 0x03, 0x01, 0x73, 0x00)
  view.setUint32(52, 1, false)
  put(56, 0x4d, 0x00)
  put(64, 0x08, 0x01, 0x67, 0x00, 0x01, 0x75, 0x00)
  view.setUint32(72, 7, false)
  return out
}

await test('a method call builds and parses back with every field', () => {
  const bytes = build_message({
    type: 'method_call',
    serial: 42,
    destination: 'org.freedesktop.DBus',
    path: '/org/freedesktop/DBus',
    interface: 'org.freedesktop.DBus',
    member: 'Hello',
    flags: 0,
  })
  const message = parse_message(bytes)
  assert.ok(!(message instanceof Error), message?.message)
  assert.equal(message.type, 'method_call')
  assert.equal(message.serial, 42)
  assert.equal(message.flags, 0)
  assert.equal(message.littleEndian, true)
  assert.equal(message.fields.destination, 'org.freedesktop.DBus')
  assert.equal(message.fields.path, '/org/freedesktop/DBus')
  assert.equal(message.fields.interface, 'org.freedesktop.DBus')
  assert.equal(message.fields.member, 'Hello')
  assert.deepEqual(message.body, [])
  assert.equal(message.signature, '')
})

await test('a signal carries a signature and a variant dict body', () => {
  const body = ['hi', new Map([['count', { signature: 'u', value: 3 }]])]
  const bytes = build_message({
    type: 'signal',
    serial: 7,
    sender: ':1.7',
    path: '/a/b',
    interface: 'org.example.Thing',
    member: 'Changed',
    signature: 'sa{sv}',
    body,
  })
  const message = parse_message(bytes)
  assert.ok(!(message instanceof Error), message?.message)
  assert.equal(message.type, 'signal')
  assert.equal(message.fields.sender, ':1.7')
  assert.equal(message.signature, 'sa{sv}')
  assert.deepEqual(message.body, body)
})

await test('an error reply keeps its name and reply serial', () => {
  const bytes = build_message({
    type: 'error',
    serial: 3,
    errorName: 'org.freedesktop.DBus.Error.Failed',
    replySerial: 9,
    signature: 's',
    body: ['boom'],
  })
  const message = parse_message(bytes)
  assert.ok(!(message instanceof Error), message?.message)
  assert.equal(message.type, 'error')
  assert.equal(message.fields.errorName, 'org.freedesktop.DBus.Error.Failed')
  assert.equal(message.fields.replySerial, 9)
  assert.deepEqual(message.body, ['boom'])
})

await test('a big-endian message decodes with the endian flag cleared', () => {
  const bytes = build_message({
    type: 'method_call',
    serial: 5,
    path: '/x',
    interface: 'a.b',
    member: 'M',
    signature: 'u',
    body: [99],
    littleEndian: false,
  })
  assert.equal(bytes[0], 0x42)
  const message = parse_message(bytes)
  assert.ok(!(message instanceof Error), message?.message)
  assert.equal(message.littleEndian, false)
  assert.equal(message.serial, 5)
  assert.deepEqual(message.body, [99])
})

await test('a message is byte-exact on the wire', () => {
  const bytes = build_message({
    type: 'method_call',
    serial: 1,
    path: '/a',
    member: 'Hi',
    signature: 's',
    body: ['x'],
  })
  const expected = from_hex(`
    6c 01 00 01 06 00 00 00 01 00 00 00 27 00 00 00
    01 01 6f 00 02 00 00 00 2f 61 00 00 00 00 00 00
    03 01 73 00 02 00 00 00 48 69 00 00 00 00 00 00
    08 01 67 00 01 73 00 00 01 00 00 00 78 00
  `)
  assert.equal(TO_HEX(bytes), TO_HEX(expected))
  assert.equal(bytes.length, 62)
})

await test('a hand-built big-endian signal parses header fields and body', () => {
  const message = parse_message(hand_signal())
  assert.ok(!(message instanceof Error), message?.message)
  assert.equal(message.type, 'signal')
  assert.equal(message.serial, 9)
  assert.equal(message.fields.path, '/s')
  assert.equal(message.fields.interface, 'a.b')
  assert.equal(message.fields.member, 'M')
  assert.equal(message.signature, 'u')
  assert.deepEqual(message.body, [7])
})

await test('message_length frames a partial buffer and a full message', () => {
  const bytes = build_message({ type: 'method_call', serial: 1, path: '/a', member: 'Hi' })
  assert.equal(message_length(bytes), bytes.length)
  assert.equal(message_length(bytes.subarray(0, 15)), null)
  assert.equal(message_length(bytes.subarray(0, 20)), null)
  assert.equal(message_length(bytes.subarray(0, bytes.length - 1)), null)
})

await test('message_length reads only the first message in a stream', () => {
  const first = build_message({ type: 'method_call', serial: 1, path: '/a', member: 'One' })
  const second = build_message({ type: 'method_call', serial: 2, path: '/a', member: 'Two' })
  const stream = new Uint8Array(first.length + second.length)
  stream.set(first)
  stream.set(second, first.length)
  assert.equal(message_length(stream), first.length)
})

await test('message_length returns null for an unknown byte order', () => {
  const bytes = build_message({ type: 'method_call', serial: 1, path: '/a', member: 'Hi' })
  bytes[0] = 0x00
  assert.equal(message_length(bytes), null)
})

await test('malformed messages are Error values', () => {
  assert.ok(parse_message(new Uint8Array(0)) instanceof Error)
  assert.ok(parse_message(new Uint8Array(15)) instanceof Error)
  const bytes = build_message({ type: 'method_call', serial: 1, path: '/a', member: 'Hi' })
  assert.ok(parse_message(bytes.subarray(0, bytes.length - 1)) instanceof Error)
  const bad_type = bytes.slice()
  bad_type[1] = 0
  assert.ok(parse_message(bad_type) instanceof Error)
  const bad_order = bytes.slice()
  bad_order[0] = 0x7a
  assert.ok(parse_message(bad_order) instanceof Error)
  const bad_fields = bytes.slice()
  new DataView(bad_fields.buffer).setUint32(12, 0xffff, true)
  assert.ok(parse_message(bad_fields) instanceof Error)
})
