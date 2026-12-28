// xinput-hierarchy — XIChangeHierarchy events, paired master removal and
// monotonic device ids.

import { assert, test } from 'test:runner'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_ERROR, XINPUT_HIERARCHY, XINPUT_HIERARCHY_FLAG } from 'rt:x11/server/protocol/xinput.js'
import { receive } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const ALL_DEVICES = 0
const HIERARCHY_EVENT = 1 << 11
const encoder = new TextEncoder()
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const named_body = (name) => {
  const bytes = [...encoder.encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const add_master = (name) => {
  const bytes = [...encoder.encode(name)]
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

const remove_master = (id, returnMode = XINPUT_HIERARCHY.Floating, pointer = 0, keyboard = 0) => [
  ...u16(XINPUT_HIERARCHY.RemoveMaster),
  ...u16(3),
  ...u16(id),
  returnMode,
  0,
  ...u16(pointer),
  ...u16(keyboard),
]

const attach_slave = (id, master) => [...u16(XINPUT_HIERARCHY.AttachSlave), ...u16(2), ...u16(id), ...u16(master)]

const detach_slave = (id) => [...u16(XINPUT_HIERARCHY.DetachSlave), ...u16(2), ...u16(id), 0, 0]

const hierarchy_body = (changes) => [...u16(changes.length), 0, 0, ...changes.flat()]

const query_device = (state, client, major, id) => {
  const reply = send(state, client, request(major, XINPUT.XIQueryDevice, [...u16(id), 0, 0])).bytes
  if (reply[0] !== 1) return reply
  const v = view(reply)
  const nameLength = v.getUint16(40, true)
  return {
    count: v.getUint16(8, true),
    id: v.getUint16(32, true),
    use: v.getUint16(34, true),
    attachment: v.getUint16(36, true),
    name: new TextDecoder().decode(reply.subarray(44, 44 + nameLength)),
  }
}

const events_of = (client, evtype) => {
  const events = client.out.filter((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === evtype)
  client.out.length = 0
  return events.map((bytes) => {
    const v = view(bytes)
    const count = v.getUint16(20, true)
    const infos = []
    for (let index = 0; index < count; index++) {
      const base = 32 + index * 12
      infos.push({
        deviceid: v.getUint16(base, true),
        attachment: v.getUint16(base + 2, true),
        use: bytes[base + 4],
        flags: v.getUint32(base + 8, true),
      })
    }
    return { flags: v.getUint32(16, true), infos }
  })
}

const scene = () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(ALL_DEVICES),
      ...u16(1),
      ...u32(HIERARCHY_EVENT),
    ]),
  )
  client.out.length = 0
  return { state, client, major }
}

await test('AddMaster emits HierarchyChanged, creates the pair and queries back', () => {
  const { state, client, major } = scene()
  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy_body([add_master('seat A')])))
  const events = events_of(client, 11)
  assert.equal(events.length, 1, 'one HierarchyChanged event')
  assert.equal(events[0].flags & XINPUT_HIERARCHY_FLAG.MasterAdded, XINPUT_HIERARCHY_FLAG.MasterAdded)
  assert.deepEqual(
    events[0].infos.map((info) => [info.deviceid, info.use, info.attachment]),
    [[6, 1, 7], [7, 2, 6]],
    'both masters are reported and paired',
  )
  const pointer = query_device(state, client, major, 6)
  const keyboard = query_device(state, client, major, 7)
  assert.deepEqual([pointer.id, pointer.use, pointer.name], [6, 1, 'seat A'])
  assert.deepEqual([keyboard.id, keyboard.use, keyboard.name], [7, 2, 'seat A'])
})

await test('AttachSlave and DetachSlave update attachment and emit hierarchy events', () => {
  const { state, client, major } = scene()
  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy_body([add_master('seat B')])))
  events_of(client, 11)

  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy_body([attach_slave(4, 6)])))
  const attached = events_of(client, 11)
  assert.equal(attached.length, 1)
  assert.equal(attached[0].flags, XINPUT_HIERARCHY_FLAG.SlaveAttached)
  assert.deepEqual(
    attached[0].infos.map((info) => [info.deviceid, info.attachment]),
    [[4, 6]],
    'the moved slave is reported with its new master',
  )
  assert.equal(query_device(state, client, major, 4).attachment, 6)

  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy_body([detach_slave(4)])))
  const detached = events_of(client, 11)
  assert.equal(detached[0].flags, XINPUT_HIERARCHY_FLAG.SlaveDetached)
  assert.deepEqual(
    detached[0].infos.map((info) => [info.deviceid, info.attachment, info.use]),
    [[4, 0, 5]],
    'a detached slave floats',
  )
  assert.equal(query_device(state, client, major, 4).attachment, 0)
})

await test('RemoveMaster removes the pair, returns slaves and never reuses ids', () => {
  const { state, client, major } = scene()
  receive(
    state,
    client,
    request(major, XINPUT.XIChangeHierarchy, hierarchy_body([add_master('seat C'), attach_slave(4, 6)])),
  )
  events_of(client, 11)

  receive(
    state,
    client,
    request(major, XINPUT.XIChangeHierarchy, hierarchy_body([remove_master(6, XINPUT_HIERARCHY.AttachToMaster, 2, 3)])),
  )
  const removed = events_of(client, 11)
  assert.equal(removed.length, 1)
  assert.equal(removed[0].flags & XINPUT_HIERARCHY_FLAG.MasterRemoved, XINPUT_HIERARCHY_FLAG.MasterRemoved)
  assert.equal(query_device(state, client, major, 4).attachment, 2, 'the slave returned to the core pointer')
  const missing = query_device(state, client, major, 6)
  const first = state.byName.get('XInputExtension').firstError
  assert.equal(missing[0], 0, 'removed pointer master is gone')
  assert.equal(missing[1], first + XINPUT_ERROR.BadDevice)
  const missingKeyboard = query_device(state, client, major, 7)
  assert.equal(missingKeyboard[0], 0, 'removed keyboard master is gone too')
  assert.equal(state.input.devices.length, 4, 'both masters were removed')

  receive(state, client, request(major, XINPUT.XIChangeHierarchy, hierarchy_body([add_master('seat D')])))
  client.out.length = 0
  const next = query_device(state, client, major, 8)
  assert.deepEqual([next.id, next.name], [8, 'seat D'], 'ids remain monotonic after removal')
  assert.equal(query_device(state, client, major, 9).name, 'seat D')
})
