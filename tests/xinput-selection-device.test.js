// xinput-selection-device — XISelectEvents is keyed by device id and sourceid,
// supports the two wildcards and rejects bad windows/devices.

import { assert, test } from 'test:runner'
import { CORE, ERROR, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_ERROR, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev } from '../src/server/devices.js'
import { button } from '../src/server/input.js'
import { create_client, receive } from '../src/server/connection.js'
import { create_window } from 'rt:x11/server/windows.js'
import { free_client_resources } from 'rt:x11/server/resources.js'
import { open_client, request, send, setup_request, u16, u32 } from './wire.js'

const ALL_DEVICES = 0
const ALL_MASTERS = 1
const BUTTON_PRESS = 1 << 4
const RAW_BUTTON_PRESS = 1 << 15

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const evtype = (bytes) => view(bytes).getUint16(8, true)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const select = (state, client, major, deviceid, words) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(deviceid),
      ...u16(words.length),
      ...words.flatMap(u32),
    ]),
  )

const attach_pointer = (state, name) =>
  attach_evdev(
    state,
    create_device({
      name,
      path: `/dev/input/${name}`,
      caps: { pointer: true, left: true, relative: true, buttonCount: 5 },
    }),
  )

const scene = () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const other = create_client(state, 0, 'other')
  receive(state, other, setup_request())
  other.out.length = 0
  client.out.length = 0
  return { state, client, other, major }
}

const xi_button_events = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === 35 && evtype(bytes) === XINPUT_EVENT.ButtonPress)
  client.out.length = 0
  return events.map((bytes) => ({
    deviceid: view(bytes).getUint16(10, true),
    detail: view(bytes).getUint32(16, true),
    sourceid: view(bytes).getUint16(52, true),
  }))
}

await test('selecting a slave id receives master events via sourceid and ignores other devices', () => {
  const { state, client, other, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  const second = attach_pointer(state, 'mouse-b')
  select(state, client, major, first.id, [BUTTON_PRESS])
  select(state, other, major, second.id, [BUTTON_PRESS])
  client.out.length = 0
  other.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: first.id, master: true })
  assert.deepEqual(xi_button_events(client), [{ deviceid: 2, detail: 1, sourceid: first.id }])
  assert.deepEqual(other.out, [], 'the other device selection sees nothing')

  button(state, 1, true, { deviceid: 2, sourceid: second.id, master: true })
  assert.deepEqual(xi_button_events(other), [{ deviceid: 2, detail: 1, sourceid: second.id }])
  assert.deepEqual(client.out, [], 'the first selection ignores the second device')
})

await test('XIAllDevices and XIAllMasterDevices wildcards both match physical pointers', () => {
  const { state, client, other, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  select(state, client, major, ALL_DEVICES, [BUTTON_PRESS])
  select(state, other, major, ALL_MASTERS, [BUTTON_PRESS])
  client.out.length = 0
  other.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: first.id, master: true })
  assert.equal(xi_button_events(client).length, 1, 'all devices matched')
  assert.equal(xi_button_events(other).length, 1, 'all masters matched')
})

await test('XISelectEvents validates the window and device id', () => {
  const { state, client, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  const firstError = state.byName.get('XInputExtension').firstError

  const badDevice = select(state, client, major, 99, [BUTTON_PRESS]).bytes
  assert.equal(badDevice[0], 0, 'an Error packet')
  assert.equal(badDevice[1], firstError + XINPUT_ERROR.BadDevice, 'BadDevice')

  const badWindow = send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(0xdead),
      ...u16(1),
      ...u16(0),
      ...u16(first.id),
      ...u16(1),
      ...u32(BUTTON_PRESS),
    ]),
  ).bytes
  assert.equal(badWindow[0], 0, 'an Error packet')
  assert.equal(badWindow[1], ERROR.Window, 'BadWindow')

  const getBad = send(state, client, request(major, XINPUT.XIGetSelectedEvents, [...u32(0xdead)])).bytes
  assert.equal(getBad[0], 0)
  assert.equal(getBad[1], ERROR.Window, 'XIGetSelectedEvents also validates the window')
})

await test('raw selections are device-filtered', () => {
  const { state, client, other, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  const second = attach_pointer(state, 'mouse-b')
  select(state, client, major, first.id, [RAW_BUTTON_PRESS])
  select(state, other, major, second.id, [RAW_BUTTON_PRESS])
  client.out.length = 0
  other.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: first.id, master: true })
  const raw = client.out.find((bytes) => bytes[0] === 35 && evtype(bytes) === XINPUT_EVENT.RawButtonPress)
  assert.ok(raw !== undefined, 'the matching raw client received the event')
  assert.equal(view(raw).getUint16(10, true), 2, 'deviceid is the master')
  assert.equal(view(raw).getUint16(20, true), first.id, 'sourceid is the physical slave')
  assert.equal(other.out.length, 0, 'the other device raw selection sees nothing')
})

await test('core duplicate suppression respects the event device', () => {
  const { state, client, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  const second = attach_pointer(state, 'mouse-b')
  const root = state.resources.get(state.screen.root)
  root.attributes.eventMasks.set(client.id, EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease)
  select(state, client, major, first.id, [BUTTON_PRESS])
  client.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: first.id, master: true })
  assert.equal(client.out.filter((bytes) => bytes[0] === 4).length, 0, 'device 6 suppresses its core press')
  assert.equal(client.out.filter((bytes) => bytes[0] === 35).length, 1, 'the XI2 press arrives instead')
  button(state, 1, false, { deviceid: 2, sourceid: first.id, master: true })
  client.out.length = 0

  button(state, 1, true, { deviceid: 2, sourceid: second.id, master: true })
  assert.equal(client.out.filter((bytes) => bytes[0] === 4).length, 1, 'device 7 still reaches the core client')
})

await test('selections are removed when their window is destroyed or their client closes', () => {
  const { state, client, major } = scene()
  const first = attach_pointer(state, 'mouse-a')
  const id = client.base | 0x700
  const window = create_window(state, client, state.resources.get(state.screen.root), id, {
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  window.mapped = true
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(window.id),
      ...u16(1),
      ...u16(0),
      ...u16(ALL_DEVICES),
      ...u16(1),
      ...u32(BUTTON_PRESS),
    ]),
  )
  assert.ok(state.xiSelections.has(`${client.id}:${window.id}`), 'the selection is stored')
  send(state, client, request(CORE.DestroyWindow, 0, [...u32(window.id)]))
  assert.equal(state.xiSelections.has(`${client.id}:${window.id}`), false, 'destroying the window drops its selection')

  select(state, client, major, first.id, [BUTTON_PRESS])
  select(state, client, major, ALL_DEVICES, [BUTTON_PRESS])
  assert.ok([...state.xiSelections.keys()].some((key) => key.startsWith(`${client.id}:`)))
  free_client_resources(state, client, () => {})
  assert.equal(
    [...state.xiSelections.keys()].some((key) => key.startsWith(`${client.id}:`)),
    false,
    'closing the client drops all of its selections',
  )
})
