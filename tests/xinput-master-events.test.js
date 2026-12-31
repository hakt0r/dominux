// xinput-master-events — master deviceid / slave sourceid delivery, core-only
// core events and dynamic slave reattachment.

import { assert, test } from 'test:runner'
import { CORE, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT, XINPUT_HIERARCHY } from 'rt:x11/server/protocol/xinput.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev, device_source } from '../src/server/devices.js'
import { button } from '../src/server/input.js'
import { create_client, receive } from '../src/server/connection.js'
import { open_client, request, send, setup_request, u16, u32 } from './wire.js'

const ALL_DEVICES = 0
const BUTTON_PRESS = 1 << 4
const RAW_BUTTON_PRESS = 1 << 15

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const add_master_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  const words = Math.ceil((8 + bytes.length) / 4)
  const padding = words * 4 - 8 - bytes.length
  return [
    ...u16(XINPUT_HIERARCHY.AddMaster),
    ...u16(words),
    ...u16(bytes.length),
    0,
    1,
    ...bytes,
    ...new Array(padding).fill(0),
  ]
}
const hierarchy = (changes) => [...u16(changes.length), 0, 0, ...changes.flat()]
const attach_slave = (id, master) => [...u16(XINPUT_HIERARCHY.AttachSlave), ...u16(2), ...u16(id), ...u16(master)]
const detach_slave = (id) => [...u16(XINPUT_HIERARCHY.DetachSlave), ...u16(2), ...u16(id), 0, 0]

const pointer_slave = (state, name, path) => {
  const evdev = create_device({
    name,
    path,
    caps: { pointer: true, left: true, relative: true, buttonCount: 5 },
  })
  const record = attach_evdev(state, evdev)
  return { evdev, record }
}

const select = (state, client, major, deviceid, mask) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(deviceid),
      ...u16(1),
      ...u32(mask),
    ]),
  )

const xi_events = (client, type) => {
  const events = client.out.filter((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === type)
  client.out.length = 0
  return events
}

const scene = () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  send(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy([add_master_body('seat B')])))
  const { evdev, record } = pointer_slave(state, 'seat B mouse', '/dev/input/event8')
  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy([attach_slave(record.id, 6)])))
  client.out.length = 0
  return { state, client, major, evdev, slave: record }
}

await test('events from a slave carry the master deviceid and slave sourceid', () => {
  const { state, client, major, evdev, slave } = scene()
  select(state, client, major, slave.id, BUTTON_PRESS)
  const source = device_source(evdev, state)
  assert.deepEqual(source, { deviceid: 6, sourceid: slave.id, master: true })
  button(state, 1, true, source)
  const events = xi_events(client, XINPUT_EVENT.ButtonPress)
  assert.equal(events.length, 1, 'the slave selection receives the event')
  assert.equal(view(events[0]).getUint16(10, true), 6, 'deviceid is the second master')
  assert.equal(view(events[0]).getUint16(52, true), slave.id, 'sourceid is the originating slave')
})

await test('a non-core master generates no core events, only XI2 events', () => {
  const { state, client, major, evdev } = scene()
  const observer = create_client(state, 0, 'core-observer')
  receive(state, observer, setup_request())
  observer.out.length = 0
  const root = state.resources.get(state.screen.root)
  root.attributes.eventMasks.set(observer.id, EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease)
  select(state, client, major, ALL_DEVICES, BUTTON_PRESS)
  client.out.length = 0
  const source = device_source(evdev, state)
  button(state, 1, true, source)
  assert.equal(observer.out.filter((bytes) => bytes[0] === 4).length, 0, 'no core ButtonPress from a non-core master')
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonPress).length, 1, 'the XI2 press still arrives')
  button(state, 1, false, source)
  client.out.length = 0

  button(state, 1, true)
  assert.equal(observer.out.filter((bytes) => bytes[0] === 4).length, 1, 'the core master still produces core events')
})

await test('floating slaves generate no events and reattaching resumes routing', () => {
  const { state, client, major, evdev, slave } = scene()
  const second = state.input.masters.get(6)
  second.pointer.buttons = 0
  state.input.pointer.buttons = 0
  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy([detach_slave(slave.id)])))
  client.out.length = 0

  const floating = device_source(evdev, state)
  assert.equal(floating.floating, true, 'a detached slave reports a floating source')
  assert.equal(floating.deviceid, 0)
  button(state, 1, true, floating)
  assert.equal(second.pointer.buttons, 0, 'the second master stays untouched')
  assert.equal(state.input.pointer.buttons, 0, 'the core pointer stays untouched')
  assert.equal(client.out.length, 0, 'no button event is emitted')

  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy([attach_slave(slave.id, 6)])))
  select(state, client, major, slave.id, BUTTON_PRESS)
  client.out.length = 0
  const source = device_source(evdev, state)
  assert.equal(source.deviceid, 6, 'attachment is resolved live')
  button(state, 1, true, source)
  assert.equal(second.pointer.buttons, 1 << 1, 'the reattached slave routes to its new master')
  assert.equal(xi_events(client, XINPUT_EVENT.ButtonPress).length, 1)
})

await test('raw selections keep the master deviceid and sourceid across masters', () => {
  const { state, client, major, evdev, slave } = scene()
  select(state, client, major, slave.id, RAW_BUTTON_PRESS)
  const source = device_source(evdev, state)
  button(state, 1, true, source)
  const raw = client.out.find((bytes) =>
    bytes[0] === 35 && view(bytes).getUint16(8, true) === XINPUT_EVENT.RawButtonPress
  )
  assert.ok(raw !== undefined, 'the raw event was delivered')
  assert.equal(view(raw).getUint16(10, true), 6, 'raw deviceid names the master')
  assert.equal(view(raw).getUint16(20, true), slave.id, 'raw sourceid names the slave')
})
