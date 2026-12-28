// input-warp — core and XI2 warp honor the source rectangle, relative
// destinations and normal motion delivery (events, XI2 crossing, cursor).

import { assert, test } from 'test:runner'
import { CORE, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { receive } from '../src/server/connection.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const ALL_MASTER = 1
const MASTER_POINTER = 2
const SLOT = 65536
const MOTION = 1 << 6
const ENTER = 1 << 7
const LEAVE = 1 << 8

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const evtype = (bytes) => view(bytes).getUint16(8, true)
const pick = (client, type) => client.out.find((bytes) => evtype(bytes) === type)

const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const mask_entry = (deviceid, mask) => [...u16(deviceid), ...u16(1), ...u32(mask)]

const select = (state, client, major, window, mask) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [...u32(window), ...u16(1), ...u16(0), ...mask_entry(ALL_MASTER, mask)]),
  )

const add_window = (state, client, id, box) => {
  const record = create_window(state, client, state.resources.get(state.screen.root), id, {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  record.mapped = true
  return record
}

const core_warp = (state, client, params) => {
  const { src = 0, dst = 0, sx = 0, sy = 0, sw = 0, sh = 0, dx = 0, dy = 0 } = params
  const body = [
    ...u32(src),
    ...u32(dst),
    ...u16(sx & 0xffff),
    ...u16(sy & 0xffff),
    ...u16(sw),
    ...u16(sh),
    ...u16(dx & 0xffff),
    ...u16(dy & 0xffff),
  ]
  receive(state, client, request(CORE.WarpPointer, 0, body))
}

const xi_warp = (state, client, major, params) => {
  const { src = 0, dst = 0, sx = 0, sy = 0, sw = 0, sh = 0, dx = 0, dy = 0, deviceid = MASTER_POINTER } = params
  const fp = (value) => u32(Math.round(value * SLOT))
  const body = [
    ...u32(src),
    ...u32(dst),
    ...fp(sx),
    ...fp(sy),
    ...u16(sw),
    ...u16(sh),
    ...fp(dx),
    ...fp(dy),
    ...u16(deviceid),
    ...u16(0),
  ]
  receive(state, client, request(major, XINPUT.XIWarpPointer, body))
}

await test('core WarpPointer inside its source rect moves relative to the pointer and emits motion', () => {
  const { state, client } = open_client()
  const window = add_window(state, client, client.base | 0x200, { x: 300, y: 200, width: 200, height: 100 })
  set_event_mask(window, client, EVENT_MASK.PointerMotion)
  state.input.pointer.x = 340
  state.input.pointer.y = 230
  client.out.length = 0

  core_warp(state, client, { src: window.id, sw: 150, sh: 80, dx: 10, dy: -5 })
  assert.equal(state.input.pointer.x, 350, 'dst_x is an offset from the current pointer when dst is None')
  assert.equal(state.input.pointer.y, 225, 'dst_y follows the same rule')
  const event = client.out.find((bytes) => bytes[0] === 6)
  assert.ok(event !== undefined, 'the warp is delivered as a MotionNotify')
  const m = view(event)
  assert.equal(m.getInt16(20, true), 350, 'root x follows the warp')
  assert.equal(m.getInt16(24, true), 50, 'event x is window-relative')
})

await test('core WarpPointer ignores a pointer outside the source rectangle', () => {
  const { state, client } = open_client()
  const window = add_window(state, client, client.base | 0x201, { x: 300, y: 200, width: 200, height: 100 })
  set_event_mask(window, client, EVENT_MASK.PointerMotion)
  state.input.pointer.x = 340
  state.input.pointer.y = 230
  client.out.length = 0

  core_warp(state, client, { src: window.id, sx: 0, sy: 0, sw: 20, sh: 20, dx: 10, dy: 10 })
  assert.equal(state.input.pointer.x, 340, 'the pointer does not move outside the source rectangle')
  assert.equal(state.input.pointer.y, 230, 'neither axis moves')
  assert.equal(client.out.length, 0, 'no motion event is generated')

  state.input.pointer.x = 100
  core_warp(state, client, { src: window.id, sw: 20, sh: 20, dx: 10, dy: 10 })
  assert.equal(state.input.pointer.x, 100, 'a pointer outside the source window is untouched')
})

await test('core WarpPointer expands zero-sized source rectangles to the window edge', () => {
  const { state, client } = open_client()
  const window = add_window(state, client, client.base | 0x202, { x: 300, y: 200, width: 200, height: 100 })
  state.input.pointer.x = 490
  state.input.pointer.y = 290

  core_warp(state, client, { src: window.id, dst: state.screen.root, dx: 5, dy: 7 })
  assert.equal(state.input.pointer.x, 5, 'a zero width uses the window width minus src_x')
  assert.equal(state.input.pointer.y, 7, 'a zero height uses the window height minus src_y')
})

await test('core WarpPointer targets a window origin and clamps to the screen', () => {
  const { state, client } = open_client()
  const window = add_window(state, client, client.base | 0x203, { x: 300, y: 200, width: 100, height: 80 })

  core_warp(state, client, { dst: window.id, dx: 12, dy: 8 })
  assert.equal(state.input.pointer.x, 312, 'dst_x is relative to the destination window origin')
  assert.equal(state.input.pointer.y, 208, 'dst_y follows the same origin')

  core_warp(state, client, { dst: state.screen.root, dx: 32767, dy: 32767 })
  assert.equal(state.input.pointer.x, state.screen.width - 1, 'the warp clamps on x')
  assert.equal(state.input.pointer.y, state.screen.height - 1, 'the warp clamps on y')
})

await test('XIWarpPointer honors the source rectangle and delivers XI2 motion and crossing', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x204, { x: 200, y: 100, width: 300, height: 200 })
  select(state, client, major, window.id, MOTION | ENTER | LEAVE)
  state.input.pointer.x = 220
  state.input.pointer.y = 120
  client.out.length = 0

  xi_warp(state, client, major, { src: window.id, sw: 300, sh: 200, dx: 10, dy: 5 })
  assert.equal(state.input.pointer.x, 230, 'dst_x is relative to the pointer when dst_win is None')
  assert.equal(state.input.pointer.y, 125, 'dst_y follows the same rule')
  assert.ok(pick(client, XINPUT_EVENT.Enter) !== undefined, 'the warp crosses into the window')
  const motion = pick(client, XINPUT_EVENT.Motion)
  assert.ok(motion !== undefined, 'the warp emits XI2 Motion')
  const m = view(motion)
  assert.equal(m.getInt32(32, true), 230 * SLOT, 'root x follows the warp')
  assert.equal(m.getInt32(88, true), 230, 'the valuator is root-relative')

  state.input.pointer.x = 50
  state.input.pointer.y = 50
  client.out.length = 0
  xi_warp(state, client, major, { src: window.id, sw: 300, sh: 200, dx: 10, dy: 5 })
  assert.equal(state.input.pointer.x, 50, 'a pointer outside the XI2 source rectangle does not move')
  assert.equal(client.out.length, 0, 'no XI2 event is emitted for a rejected warp')
})

await test('XIWarpPointer targets a destination window', () => {
  const { state, client } = open_client()
  const major = major_of(state, client)
  const window = add_window(state, client, client.base | 0x205, { x: 200, y: 100, width: 300, height: 200 })

  xi_warp(state, client, major, { dst: window.id, dx: 15, dy: 25 })
  assert.equal(state.input.pointer.x, 215, 'dst_x is relative to dst_win')
  assert.equal(state.input.pointer.y, 125, 'dst_y is relative to dst_win')
})
