// Core replies that toolkits block on: mapping setters, keyboard grab and color
// cells must answer, and the RANDR monitor/screen-info replies must match the
// lengths libXrandr computes from their fixed fields.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { RANDR } from 'rt:x11/server/protocol/randr.js'
import { create_client } from '../src/server/connection.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const reply_in = (output) => {
  for (let offset = 0; offset + 32 <= output.bytes.length; offset += 32) {
    if (output.bytes[offset] === 1) return output.bytes.subarray(offset, offset + 32)
  }
  return null
}

const extension_major = (state, client, name) => {
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes
  return reply[9]
}

await test('SetPointerMapping answers with a status reply', () => {
  const { state, client } = open_client()
  const output = send(state, client, request(CORE.SetPointerMapping, 3, [1, 2, 3, 0]))
  assert.ok(output !== null, 'the client is not left waiting')
  const reply = output.bytes
  assert.equal(reply[0], 1, 'reply type')
  assert.equal(view_of(reply).getUint32(4, true), 0, 'no payload beyond the header')
})

await test('SetModifierMapping answers with a status reply', () => {
  const { state, client } = open_client()
  const output = send(state, client, request(CORE.SetModifierMapping, 1, [0, 0, 0, 0, 0, 0, 0, 0]))
  assert.ok(reply_in(output) !== null, 'the client is not left waiting')
})

await test('GrabKeyboard answers Success instead of hanging the toolkit', () => {
  const { state, client } = open_client()
  const body = [...u32(ROOT_WINDOW), ...u32(0), 1, 1, 0, 0]
  const output = send(state, client, request(CORE.GrabKeyboard, 0, body))
  assert.ok(output !== null, 'GrabKeyboard has a reply')
  assert.equal(output.bytes[0], 1, 'reply type')
})

await test('grab opcodes use the X11 wire numbers', () => {
  assert.equal(CORE.GrabPointer, 26, 'GrabPointer')
  assert.equal(CORE.UngrabPointer, 27, 'UngrabPointer')
  assert.equal(CORE.GrabServer, 36, 'GrabServer')
  assert.equal(CORE.UngrabServer, 37, 'UngrabServer')
})

// rofi grabs the pointer before creating its window and blocks until it sees
// this reply, so the request must be answered on wire opcode 26.
await test('GrabPointer answers with a status reply', () => {
  const { state, client } = open_client()
  const body = [
    ...u32(ROOT_WINDOW),
    ...u16(0x0008),
    1,
    1,
    ...u32(ROOT_WINDOW),
    ...u32(0),
    ...u32(0),
  ]
  const output = send(state, client, request(26, 1, body))
  assert.ok(output !== null, 'GrabPointer has a reply')
  assert.equal(output.bytes[0], 1, 'reply type')
  assert.equal(view_of(output.bytes).getUint32(4, true), 0, 'no payload beyond the header')
})

await test('GrabServer is silent', () => {
  const { state, client } = open_client()
  assert.equal(send(state, client, request(36, 0)), null, 'GrabServer must not emit a reply')
})

await test('AllocColorCells returns one mask per plane', () => {
  const { state, client } = open_client()
  const id = client.base | 0x20
  send(
    state,
    client,
    request(CORE.CreateColormap, 0, [
      ...u32(id),
      ...u32(ROOT_WINDOW),
      ...u32(0x21),
    ]),
  )
  const reply = send(
    state,
    client,
    request(CORE.AllocColorCells, 0, [
      ...u32(id),
      ...u16(2),
      ...u16(2),
    ]),
  ).bytes
  assert.equal(view_of(reply).getUint32(4, true), 4, 'two pixels and two masks follow the fixed fields')
  assert.equal(view_of(reply).getUint32(32, true), 0, 'first pixel')
  assert.equal(view_of(reply).getUint32(40, true), 1, 'first plane mask')
  assert.equal(view_of(reply).getUint32(44, true), 2, 'second plane mask')
})

await test('mapping a window emits VisibilityNotify and focusing it emits FocusIn', () => {
  const { state, client } = open_client()
  const receiver = create_client(state, 0, 'receiver')
  receiver.setupDone = true
  const id = receiver.base | 1
  const eventMask = (1 << 16) | (1 << 21)
  send(
    state,
    receiver,
    request(CORE.CreateWindow, 0, [
      ...u32(id),
      ...u32(ROOT_WINDOW),
      ...u16(0),
      ...u16(0),
      ...u16(10),
      ...u16(10),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0x800),
      ...u32(eventMask),
    ]),
  )
  const mapped = send(state, receiver, request(CORE.MapWindow, 0, u32(id)))
  assert.ok(mapped.bytes.includes(15), 'VisibilityNotify reached the selector')
  send(state, client, request(CORE.SetInputFocus, 0, [...u32(id), ...u32(0)]))
  assert.ok(receiver.out.some((packet) => packet[0] === 9), 'FocusIn reached the selector')
})

await test('RANDR GetMonitors declares its monitor list and millimetres', () => {
  const { state, client } = open_client()
  const major = extension_major(state, client, 'RANDR')
  const reply = send(state, client, request(major, RANDR.GetMonitors, [...u32(ROOT_WINDOW), 1, 0, 0, 0])).bytes
  const monitors = view_of(reply).getUint32(12, true)
  const outputs = view_of(reply).getUint32(16, true)
  assert.equal(monitors, 1, 'one monitor')
  assert.equal(reply.length, 32 + 24 + outputs * 4, 'length covers monitor info and outputs')
  assert.equal(view_of(reply).getUint32(32 + 16, true), state.screen.mmWidth, 'monitor millimetre width')
  assert.equal(view_of(reply).getUint32(32 + 20, true), state.screen.mmHeight, 'monitor millimetre height')
})

await test('RANDR GetScreenInfo advertises no refresh rates and just sizes', () => {
  const { state, client } = open_client()
  const major = extension_major(state, client, 'RANDR')
  const reply = send(state, client, request(major, RANDR.GetScreenInfo, u32(ROOT_WINDOW))).bytes
  assert.equal(view_of(reply).getUint16(28, true), 0, 'nrateEnts is zero')
  assert.equal(view_of(reply).getUint32(4, true), 2, 'only the size list follows')
  const sizes = view_of(reply).getUint16(20, true)
  assert.ok(sizes >= 1, 'at least one size')
  assert.equal(reply.length, 32 + sizes * 8, 'declared length covers the size list')
})
