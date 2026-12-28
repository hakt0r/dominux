// xinput-select — XISelectEvents replaces one device's mask, never the client's
// whole selection. GTK4 selects button events on the master devices and
// device/hierarchy changes on all devices in two separate requests; dropping
// the first selection is what makes a GTK4 window ignore every click.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { button } from '../src/server/input.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const MASTER_DEVICES = 1
const ALL_DEVICES = 0
const BUTTON_PRESS = 1 << 4
const DEVICE_CHANGED = 1 << 1
const HIERARCHY_CHANGED = 1 << 11

const extension_major = (state, client) => {
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes
  return reply[9]
}

const mask_entry = (deviceid, words) => [...u16(deviceid), ...u16(words.length), ...words.flatMap(u32)]

const select = (state, client, major, window, entries) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [...u32(window), ...u16(entries.length), ...u16(0), ...entries.flat()]),
  )

const selected = (state, client, major, window) => {
  const reply = send(state, client, request(major, XINPUT.XIGetSelectedEvents, [...u32(window)]))
  const view = view_of(reply.bytes)
  const count = view.getUint16(8, true)
  const masks = []
  let offset = 32
  for (let index = 0; index < count; index++) {
    const deviceid = view.getUint16(offset, true)
    const length = view.getUint16(offset + 2, true)
    masks.push({ deviceid, press: (view.getUint32(offset + 4, true) & BUTTON_PRESS) !== 0 })
    offset += 4 + length * 4
  }
  return masks
}

const open = () => {
  const { state, client } = open_client()
  return { state, client, major: extension_major(state, client), window: state.screen.root }
}

const xi2_event = (bytes) => ({
  type: bytes[0],
  extension: bytes[1],
  evtype: view_of(bytes).getUint16(8, true),
  deviceid: view_of(bytes).getUint16(10, true),
  detail: view_of(bytes).getUint32(16, true),
  event: view_of(bytes).getUint32(24, true),
})

await test('a second XISelectEvents request keeps the first device selection', () => {
  const { state, client, major, window } = open()
  select(state, client, major, window, [mask_entry(MASTER_DEVICES, [BUTTON_PRESS])])
  select(state, client, major, window, [mask_entry(ALL_DEVICES, [DEVICE_CHANGED | HIERARCHY_CHANGED])])

  assert.deepEqual(selected(state, client, major, window), [
    { deviceid: ALL_DEVICES, press: false },
    { deviceid: MASTER_DEVICES, press: true },
  ])
})

await test('a button press reaches a client that only selected XI2 events', () => {
  const { state, client, major, window } = open()
  select(state, client, major, window, [mask_entry(MASTER_DEVICES, [BUTTON_PRESS])])

  button(state, 1, true)
  const output = take_output(client)
  assert.notEqual(output, null, 'the press is delivered')
  assert.equal(output.bytes.length, 84, 'exactly one device event, not a duplicate')
  assert.deepEqual(xi2_event(output.bytes), {
    type: 35,
    extension: major,
    evtype: XINPUT_EVENT.ButtonPress,
    deviceid: 2,
    detail: 1,
    event: window,
  })
})

await test('an empty mask clears one device and leaves the others selected', () => {
  const { state, client, major, window } = open()
  select(state, client, major, window, [
    mask_entry(MASTER_DEVICES, [BUTTON_PRESS]),
    mask_entry(ALL_DEVICES, [DEVICE_CHANGED]),
  ])
  select(state, client, major, window, [mask_entry(MASTER_DEVICES, [])])

  assert.deepEqual(selected(state, client, major, window), [{ deviceid: ALL_DEVICES, press: false }])
  button(state, 1, true)
  assert.equal(take_output(client), null, 'the cleared device no longer receives button presses')
})
