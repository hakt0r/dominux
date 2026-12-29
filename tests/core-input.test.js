// Core input: the XI1 device list and the XI1 device-property round-trip. The
// generated readers in toolkits validate every reply against its length field,
// so the exact byte layout matters as much as the values.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { CORE, ERROR, EVENT_MASK, FOCUS, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { create_client } from '../src/server/connection.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const extension_major = (state, client, name) => {
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes
  return { major: reply[9], present: reply[8] === 1 }
}

const read_names = (reply, devices) => {
  let offset = 32 + devices * 8
  let classes = 0
  for (let i = 0; i < devices; i++) classes += reply[32 + i * 8 + 5]
  for (let i = 0; i < classes; i++) offset += reply[offset + 1]
  const names = []
  for (let i = 0; i < devices; i++) {
    const length = reply[offset]
    names.push(new TextDecoder().decode(reply.subarray(offset + 1, offset + 1 + length)))
    offset += 1 + length
  }
  return { names, end: offset }
}

await test('XI1 ListInputDevices is length-consistent and names every device', () => {
  const { state, client } = open_client()
  const { major, present } = extension_major(state, client, 'XInputExtension')
  assert.equal(present, true, 'XInputExtension is advertised')

  const reply = send(state, client, request(major, 2)).bytes
  assert.equal(reply[0], 1, 'reply type')
  assert.equal(reply[1], 2, 'xi_reply_type is ListInputDevices')
  const length = view_of(reply).getUint32(4, true)
  assert.equal(reply.length, 32 + length * 4, 'declared length covers the packet')

  const devices = reply[8]
  assert.equal(devices, 4, 'four devices')
  for (let i = 0; i < devices; i++) assert.ok(reply[32 + i * 8 + 5] >= 1, 'every device carries class info')

  const { names, end } = read_names(reply, devices)
  assert.equal(
    names.join('|'),
    [
      'Virtual core pointer',
      'Virtual core keyboard',
      'dominux evdev pointer',
      'dominux evdev keyboard',
    ].join('|'),
    'names are packed without per-name padding',
  )
  assert.equal((end + 4) & ~3, reply.length, 'one pad byte separates names from the final align')
})

await test('XI1 GetDeviceProperty answers with an empty property instead of BadRequest', () => {
  const { state, client } = open_client()
  const { major } = extension_major(state, client, 'XInputExtension')
  const property = view_of(send(state, client, request(CORE.InternAtom, 0, named_body('DOMINUX_TEST'))).bytes)
    .getUint32(8, true)

  const body = [...u32(property), ...u32(0), ...u32(0), ...u32(0xffffffff), 2, 0, 0, 0]
  const reply = send(state, client, request(major, 39, body)).bytes
  assert.equal(reply[0], 1, 'GetDeviceProperty returns a reply')
  assert.equal(reply[1], 39, 'xi_reply_type is GetDeviceProperty')
  assert.equal(view_of(reply).getUint32(8, true), 0, 'no property type')
  assert.equal(reply[20], 0, 'format 0 when absent')
  assert.equal(reply[21], 2, 'reply names the queried device')
})

await test('QueryPointer puts root first and same-screen in the reply data byte', () => {
  const { state, client } = open_client()
  const reply = send(state, client, request(CORE.QueryPointer, 0, [...u32(ROOT_WINDOW)])).bytes
  const view = view_of(reply)
  assert.equal(reply[0], 1, 'reply type')
  assert.equal(reply[1], 1, 'same-screen is the data byte')
  assert.equal(view.getUint32(8, true), ROOT_WINDOW, 'root is the first body field')
  assert.equal(view.getUint32(12, true), 0, 'no child under the pointer')
  assert.equal(view.getInt16(16, true), state.input.pointer.x, 'root-x follows')
  assert.equal(view.getInt16(20, true), state.input.pointer.x, 'win-x matches root-x on the root window')
})

const focus_events = (client) => {
  const events = client.out.map((bytes) => ({
    type: bytes[0],
    detail: bytes[1],
    mode: bytes[8],
    window: view_of(bytes).getUint32(4, true),
  }))
  client.out = []
  return events
}

const focus_tree = (state, client, id, parent) =>
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(id),
      ...u32(parent),
      ...u16(0),
      ...u16(0),
      ...u16(10),
      ...u16(10),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0),
    ]),
  )

await test('SetInputFocus notifies the selecting ancestor and descendant', () => {
  const { state, client } = open_client()
  const seen = create_client(state, 0, 'focus-observer')
  seen.setupDone = true
  const top = client.base | 1
  const child = client.base | 2
  focus_tree(state, client, top, ROOT_WINDOW)
  focus_tree(state, client, child, top)
  send(state, client, request(CORE.MapWindow, 0, [...u32(top)]))
  send(state, client, request(CORE.MapWindow, 0, [...u32(child)]))
  for (const window of [top, child]) {
    send(
      state,
      seen,
      request(CORE.ChangeWindowAttributes, 0, [...u32(window), ...u32(2048), ...u32(EVENT_MASK.FocusChange)]),
    )
  }

  send(state, client, request(CORE.SetInputFocus, 0, [...u32(top), ...u32(0)]))
  focus_events(seen)
  send(state, client, request(CORE.SetInputFocus, 0, [...u32(child), ...u32(0)]))
  assert.deepEqual(focus_events(seen), [
    { type: 10, detail: NOTIFY_DETAIL.Inferior, mode: NOTIFY_MODE.Normal, window: top },
    { type: 9, detail: NOTIFY_DETAIL.Ancestor, mode: NOTIFY_MODE.Normal, window: child },
  ], 'the parent sees FocusOut Inferior and the child FocusIn Ancestor')
})

await test('SetInputFocus rejects an unviewable window with BadMatch and an invalid revertTo with BadValue', () => {
  const { state, client } = open_client()
  const unmapped = client.base | 3
  focus_tree(state, client, unmapped, ROOT_WINDOW)

  const hidden = send(state, client, request(CORE.SetInputFocus, 0, [...u32(unmapped), ...u32(0)]))
  assert.equal(hidden.bytes[1], ERROR.Match, 'an unmapped focus window is BadMatch')
  assert.equal(state.input.keyboard.focus, FOCUS.PointerRoot, 'the focus did not move')

  const mapped = client.base | 4
  focus_tree(state, client, mapped, ROOT_WINDOW)
  send(state, client, request(CORE.MapWindow, 0, [...u32(mapped)]))
  const invalid = send(state, client, request(CORE.SetInputFocus, 9, [...u32(mapped), ...u32(0)]))
  assert.equal(invalid.bytes[1], ERROR.Value, 'a revertTo outside None/PointerRoot/Parent is BadValue')
  assert.equal(state.input.keyboard.focus, FOCUS.PointerRoot, 'the invalid request changed nothing')

  const missing = send(state, client, request(CORE.SetInputFocus, 0, [...u32(client.base | 0x7f), ...u32(0)]))
  assert.equal(missing.bytes[1], ERROR.Window, 'an unknown focus window is BadWindow')
})

await test('SendEvent reaches the client that created the destination window', () => {
  const { state, client } = open_client()
  const receiver = create_client(state, 0, 'receiver')
  receiver.setupDone = true

  const id = receiver.base | 1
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
      ...u32(0),
    ]),
  )

  const payload = new Array(32).fill(0)
  payload[0] = 33
  payload[1] = 32
  payload.splice(4, 4, ...u32(0x11223344))
  payload.splice(8, 4, ...u32(0x55667788))
  payload.splice(12, 4, ...u32(9))
  send(state, client, request(CORE.SendEvent, 0, [...u32(id), ...u32(0), ...payload]))

  const delivered = receiver.out.find((packet) => packet.length === 32 && (packet[0] & 0x7f) === 33)
  assert.ok(delivered !== undefined, 'the event was queued to the owner')
  assert.equal(delivered[0], 33 | 0x80, 'the synthetic send_event bit is set')
  assert.equal(view_of(delivered).getUint32(4, true), 0x11223344, 'the ClientMessage window field is preserved')
  assert.equal(view_of(delivered).getUint32(8, true), 0x55667788, 'the ClientMessage type field is preserved')
  assert.equal(view_of(delivered).getUint32(12, true), 9, 'the ClientMessage data is preserved')
})
