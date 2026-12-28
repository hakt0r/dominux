// barriers — XFixes pointer barrier geometry, blocking directions, device
// lists and XI2 release tokens.

import { assert, test } from 'test:runner'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { XFIXES, XFIXES_ERROR } from 'rt:x11/server/protocol/xfixes.js'
import { XINPUT, XINPUT_EVENT, XINPUT_HIERARCHY } from 'rt:x11/server/protocol/xinput.js'
import { motion } from '../src/server/input.js'
import { receive } from '../src/server/connection.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const SLOT = 65536
const POSITIVE_X = 1 << 0
const NEGATIVE_X = 1 << 2
const BARRIER_HIT = 1 << 25
const BARRIER_LEAVE = 1 << 26
const ALL_DEVICES = 0

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const named_body = (name) => {
  const bytes = [...new TextEncoder().encode(name)]
  return [...u16(bytes.length), ...u16(0), ...bytes]
}
const extension_major = (state, client, name) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes[9]

const create_body = (id, window, { x1 = 0, y1 = 0, x2 = 0, y2 = 0, directions = 0, devices = [] } = {}) => [
  ...u32(id),
  ...u32(window),
  ...u16(x1 & 0xffff),
  ...u16(y1 & 0xffff),
  ...u16(x2 & 0xffff),
  ...u16(y2 & 0xffff),
  ...u32(directions),
  ...u16(0),
  ...u16(devices.length),
  ...devices.flatMap((id) => u16(id)),
]

const scene = () => {
  const { state, client } = open_client()
  const xfixes = extension_major(state, client, 'XFIXES')
  const xi = extension_major(state, client, 'XInputExtension')
  return { state, client, xfixes, xi }
}

const add_master = (state, client, xi, name) => {
  const bytes = [...new TextEncoder().encode(name)]
  const words = Math.ceil((8 + bytes.length) / 4)
  const padding = words * 4 - 8 - bytes.length
  const change = [
    ...u16(XINPUT_HIERARCHY.AddMaster),
    ...u16(words),
    ...u16(bytes.length),
    0,
    1,
    ...bytes,
    ...new Array(padding).fill(0),
  ]
  send(state, client, request(xi, XINPUT.XIChangeHierarchy, [...u16(1), 0, 0, ...change]))
  return state.input.masters.get(6)
}

const select_barrier_events = (state, client, xi) =>
  send(
    state,
    client,
    request(xi, XINPUT.XISelectEvents, [
      ...u32(state.screen.root),
      ...u16(1),
      ...u16(0),
      ...u16(ALL_DEVICES),
      ...u16(1),
      ...u32(BARRIER_HIT | BARRIER_LEAVE),
    ]),
  )

const barrier_events = (client, type) => {
  const events = client.out.filter((bytes) => bytes[0] === 35 && view(bytes).getUint16(8, true) === type)
  client.out.length = 0
  return events
}

await test('CreatePointerBarrier stores geometry, directions and its device list', () => {
  const { state, client, xfixes } = scene()
  const id = 0x880001
  const response = send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 5, x2: 100, y2: 205, directions: POSITIVE_X, devices: [6, 8] }),
    ),
  )
  assert.equal(response, null)
  const barrier = state.pointerBarriers.get(id)
  assert.ok(barrier !== undefined, 'the barrier is stored by id')
  assert.equal(barrier.window, state.screen.root, 'the barrier remembers its drawable')
  assert.deepEqual([barrier.x1, barrier.y1, barrier.x2, barrier.y2], [100, 5, 100, 205], 'geometry is kept')
  assert.equal(barrier.directions, POSITIVE_X, 'directions are kept')
  assert.deepEqual(barrier.devices, [6, 8], 'the device list is kept')
})

await test('a directional barrier blocks crossing and emits BarrierHit with an eventid', () => {
  const { state, client, xfixes, xi } = scene()
  const id = 0x880002
  send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 0, x2: 100, y2: 200, directions: POSITIVE_X }),
    ),
  )
  select_barrier_events(state, client, xi)
  client.out.length = 0
  state.input.pointer.x = 90
  state.input.pointer.y = 50
  motion(state, 110, 50)
  assert.equal(state.input.pointer.x, 99, 'positive X crossing is clamped before the barrier')
  const hits = barrier_events(client, XINPUT_EVENT.BarrierHit)
  assert.equal(hits.length, 1, 'one BarrierHit is emitted')
  assert.equal(view(hits[0]).getUint32(28, true), id, 'the event names the barrier')
  assert.ok(view(hits[0]).getUint32(16, true) > 0, 'the event carries a release eventid')
  assert.equal(view(hits[0]).getInt32(44, true), 99 * SLOT, 'the hit reports the clamped position')
})

await test('the direction mask is honoured in the allowed direction', () => {
  const { state, client, xfixes } = scene()
  const id = 0x880003
  send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 0, x2: 100, y2: 200, directions: POSITIVE_X }),
    ),
  )
  state.input.pointer.x = 110
  state.input.pointer.y = 50
  motion(state, 90, 50)
  assert.equal(state.input.pointer.x, 90, 'negative X crossing is allowed when only PositiveX is set')
  state.input.pointer.x = 90
  motion(state, 110, 50)
  assert.equal(state.input.pointer.x, 99, 'the blocked direction still stops the pointer')
})

await test('a barrier device list restricts blocking to the listed devices', () => {
  const { state, client, xfixes, xi } = scene()
  const second = add_master(state, client, xi, 'seat B')
  const id = 0x880004
  send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 0, x2: 100, y2: 200, directions: POSITIVE_X, devices: [6] }),
    ),
  )
  state.input.pointer.x = 90
  state.input.pointer.y = 40
  motion(state, 110, 40)
  assert.equal(state.input.pointer.x, 110, 'another master crosses freely')

  second.pointer.x = 90
  second.pointer.y = 40
  motion(state, 110, 40, null, null, null, second)
  assert.equal(second.pointer.x, 99, 'the listed master is blocked')
})

await test('moving away from a hit barrier emits BarrierLeave and a later crossing hits again', () => {
  const { state, client, xfixes, xi } = scene()
  const id = 0x880007
  send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 0, x2: 100, y2: 200, directions: POSITIVE_X }),
    ),
  )
  select_barrier_events(state, client, xi)
  state.input.pointer.x = 90
  state.input.pointer.y = 50
  client.out.length = 0
  motion(state, 110, 50)
  assert.equal(barrier_events(client, XINPUT_EVENT.BarrierHit).length, 1, 'the first crossing hits')
  motion(state, 80, 50)
  assert.equal(state.input.pointer.x, 80, 'moving away is allowed')
  const leaves = barrier_events(client, XINPUT_EVENT.BarrierLeave)
  assert.equal(leaves.length, 1, 'leaving the barrier emits BarrierLeave')
  assert.equal(view(leaves[0]).getUint32(36, true), 0, 'not a pointer-released leave')
  motion(state, 110, 50)
  assert.equal(barrier_events(client, XINPUT_EVENT.BarrierHit).length, 1, 'a later crossing hits again')
})

await test('XIBarrierReleasePointer releases the barrier for the next crossing', () => {
  const { state, client, xfixes, xi } = scene()
  const id = 0x880005
  send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 0, x2: 100, y2: 200, directions: POSITIVE_X }),
    ),
  )
  select_barrier_events(state, client, xi)
  state.input.pointer.x = 90
  state.input.pointer.y = 50
  client.out.length = 0
  motion(state, 110, 50)
  const hit = barrier_events(client, XINPUT_EVENT.BarrierHit)[0]
  assert.ok(hit !== undefined, 'the pointer hit the barrier')
  const eventid = view(hit).getUint32(16, true)

  receive(
    state,
    client,
    request(xi, XINPUT.XIBarrierReleasePointer, [
      ...u32(1),
      ...u16(2),
      ...u16(0),
      ...u32(id),
      ...u32(eventid),
    ]),
  )
  assert.equal(state.input.masters.get(2).barrierReleases.get(id).released, true, 'the release token is stored')
  motion(state, 110, 50)
  assert.equal(state.input.pointer.x, 110, 'the released barrier lets the pointer through')
  const leaves = barrier_events(client, XINPUT_EVENT.BarrierLeave)
  assert.equal(leaves.length, 1, 'a BarrierLeave reports the release')
  assert.equal(view(leaves[0]).getUint32(36, true) & 1, 1, 'the pointer-released flag is set')
})

await test('DestroyPointerBarrier removes the barrier and ignores unknown ids', () => {
  const { state, client, xfixes } = scene()
  const id = 0x880006
  send(
    state,
    client,
    request(
      xfixes,
      XFIXES.CreatePointerBarrier,
      create_body(id, state.screen.root, { x1: 100, y1: 0, x2: 100, y2: 200, directions: POSITIVE_X }),
    ),
  )
  assert.equal(send(state, client, request(xfixes, XFIXES.DestroyPointerBarrier, u32(id))), null)
  assert.equal(state.pointerBarriers.has(id), false, 'the barrier is gone')
  state.input.pointer.x = 90
  state.input.pointer.y = 50
  motion(state, 110, 50)
  assert.equal(state.input.pointer.x, 110, 'the pointer crosses freely after destroy')

  const bad = send(state, client, request(xfixes, XFIXES.DestroyPointerBarrier, u32(0x88fff0))).bytes
  assert.equal(bad[0], 0, 'an unknown barrier is an error')
  assert.equal(bad[1], state.byName.get('XFIXES').firstError + XFIXES_ERROR.BadBarrier)
})
