// pointer-implicit-grab — a ButtonPress installs the automatic pointer grab to
// the window that received it, so pressed-button motion and release keep
// reaching that window with X's pre-event button masks.

import { assert, test } from 'test:runner'
import { ALLOW, CORE, EVENT_MASK, GRAB_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_client, receive } from '../src/server/connection.js'
import { active_pointer, ANY_MODIFIER, grab_button } from 'rt:x11/server/grabs.js'
import { allow_events, button, motion } from '../src/server/input.js'
import { named_body, open_client, request, send, setup_request, u16, u32 } from './wire.js'

const BUTTON_MASK = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease
const DRAG_MASK = BUTTON_MASK | EVENT_MASK.ButtonMotion | EVENT_MASK.Button1Motion | EVENT_MASK.PointerMotion
const BUTTON1 = 1 << 8
const XI_BUTTON1 = 1 << 1
const XI_PRESS = 1 << 4
const XI_RELEASE = 1 << 5
const XI_MOTION = 1 << 6

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const create_window = (state, client, id, { x, y, width, height, mask = 0 }) => {
  send(state, client, request(CORE.CreateWindow, 0, [
    ...u32(id),
    ...u32(state.screen.root),
    ...u16(x),
    ...u16(y),
    ...u16(width),
    ...u16(height),
    ...u16(0),
    ...u16(1),
    ...u32(0),
    ...u32(mask === 0 ? 0 : 2048),
    ...(mask === 0 ? [] : u32(mask)),
  ]))
  send(state, client, request(CORE.MapWindow, 0, u32(id)))
  const window = state.resources.get(id)
  assert.equal(window.mapped, true, 'the test window is mapped')
  return window
}

const extra_client = (state, name) => {
  const client = create_client(state, 0, name)
  receive(state, client, setup_request())
  client.out.length = 0
  return client
}

const core_event = (bytes) => {
  const v = view(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: v.getUint32(12, true),
    child: v.getUint32(16, true),
    rootX: v.getInt16(20, true),
    rootY: v.getInt16(22, true),
    eventX: v.getInt16(24, true),
    eventY: v.getInt16(26, true),
    state: v.getUint16(28, true),
  }
}

const xi2_select = (state, client, major, window, mask) =>
  send(state, client, request(major, XINPUT.XISelectEvents, [
    ...u32(window),
    ...u16(1),
    ...u16(0),
    ...u16(1),
    ...u16(1),
    ...u32(mask),
  ]))

const xi2_events = (client, type) =>
  client.out.filter((bytes) =>
    bytes[0] === 35 && view(bytes).getUint16(8, true) === type
  )

const xi2_fields = (bytes) => {
  const v = view(bytes)
  return {
    detail: v.getUint32(16, true),
    rootX: v.getInt32(32, true) >> 16,
    rootY: v.getInt32(36, true) >> 16,
    eventX: v.getInt32(40, true) >> 16,
    eventY: v.getInt32(44, true) >> 16,
    event: v.getUint32(24, true),
    buttons: v.getUint32(80, true),
  }
}

await test('implicit grab keeps core motion and release on the pressed window', () => {
  const { state, client } = open_client()
  const w1 = create_window(state, client, client.base | 0x200, {
    x: 100, y: 100, width: 100, height: 100, mask: DRAG_MASK,
  })
  const other = extra_client(state, 'other')
  const w2 = create_window(state, other, other.base | 0x201, {
    x: 400, y: 400, width: 100, height: 100, mask: DRAG_MASK,
  })
  state.input.pointer.x = 110
  state.input.pointer.y = 110
  client.out.length = 0
  other.out.length = 0

  button(state, 1, true)
  assert.deepEqual(core_event(client.out[0]), {
    type: 4, detail: 1, event: w1.id, child: 0,
    rootX: 110, rootY: 110, eventX: 10, eventY: 10, state: 0,
  }, 'ButtonPress carries the pre-press state and the window coordinates')
  assert.equal(active_pointer(state)?.implicit, true, 'the press installed an implicit grab')
  assert.equal(active_pointer(state).window, w1.id, 'the grab is on the pressed window')

  client.out.length = 0
  other.out.length = 0
  motion(state, 450, 450)
  assert.deepEqual(core_event(client.out[0]), {
    type: 6, detail: 0, event: w1.id, child: 0,
    rootX: 450, rootY: 450, eventX: 350, eventY: 350, state: BUTTON1,
  }, 'pressed-button motion still reaches the pressed window, relative to it')
  assert.equal(other.out.length, 0, 'the window under the pointer sees nothing while grabbed')

  client.out.length = 0
  other.out.length = 0
  button(state, 1, false)
  assert.deepEqual(core_event(client.out[0]), {
    type: 5, detail: 1, event: w1.id, child: 0,
    rootX: 450, rootY: 450, eventX: 350, eventY: 350, state: BUTTON1,
  }, 'ButtonRelease carries the held-button state to the pressed window')
  assert.equal(active_pointer(state), null, 'releasing the last button ends the implicit grab')

  client.out.length = 0
  other.out.length = 0
  motion(state, 460, 450)
  assert.equal(client.out.length, 0, 'the old window no longer receives motion')
  assert.deepEqual(core_event(other.out[0]), {
    type: 6, detail: 0, event: w2.id, child: 0,
    rootX: 460, rootY: 450, eventX: 60, eventY: 50, state: 0,
  }, 'ordinary routing resumes at the window under the pointer')
})

await test('implicit grab keeps XI2 drag events on the pressed window with X button bits', () => {
  const { state, client } = open_client()
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]
  const w1 = create_window(state, client, client.base | 0x210, { x: 100, y: 100, width: 100, height: 100 })
  const other = extra_client(state, 'other')
  const w2 = create_window(state, other, other.base | 0x211, { x: 400, y: 400, width: 100, height: 100 })
  xi2_select(state, client, major, w1.id, XI_PRESS | XI_RELEASE | XI_MOTION)
  xi2_select(state, other, major, w2.id, XI_PRESS | XI_RELEASE | XI_MOTION)
  state.input.pointer.x = 110
  state.input.pointer.y = 110
  client.out.length = 0
  other.out.length = 0

  button(state, 1, true)
  const press = xi2_events(client, XINPUT_EVENT.ButtonPress)
  assert.equal(press.length, 1, 'the XI2 press reached the pressed window')
  assert.deepEqual(xi2_fields(press[0]), {
    detail: 1, rootX: 110, rootY: 110, eventX: 10, eventY: 10, event: w1.id, buttons: 0,
  }, 'XI2 ButtonPress carries the pre-press button mask')
  assert.equal(active_pointer(state).window, w1.id, 'the XI2 press installed the implicit grab')

  client.out.length = 0
  other.out.length = 0
  motion(state, 450, 450)
  const moved = xi2_events(client, XINPUT_EVENT.Motion)
  assert.equal(moved.length, 1, 'XI2 motion follows the implicit grab window')
  assert.deepEqual(xi2_fields(moved[0]), {
    detail: 0, rootX: 450, rootY: 450, eventX: 350, eventY: 350, event: w1.id, buttons: XI_BUTTON1,
  }, 'XI2 held-button motion reports button 1 as bit 1, the mask GTK indexes')
  assert.equal(other.out.length, 0, 'the window under the pointer sees no XI2 events')

  client.out.length = 0
  other.out.length = 0
  button(state, 1, false)
  const release = xi2_events(client, XINPUT_EVENT.ButtonRelease)
  assert.equal(release.length, 1, 'XI2 release reaches the pressed window')
  assert.equal(xi2_fields(release[0]).buttons, XI_BUTTON1, 'ButtonRelease carries the held button mask')
  assert.equal(active_pointer(state), null, 'the implicit grab ends with the last button')
})

await test('ReplayPointer reissues the press to an XI2 client and starts its implicit grab', () => {
  const { state, client } = open_client()
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]
  const target = extra_client(state, 'target')
  const window = create_window(state, target, target.base | 0x220, { x: 100, y: 100, width: 200, height: 200 })
  xi2_select(state, target, major, window.id, XI_PRESS | XI_RELEASE | XI_MOTION)
  grab_button(state, {
    client,
    window: window.id,
    code: 1,
    modifiers: ANY_MODIFIER,
    eventMask: EVENT_MASK.ButtonPress,
    pointerMode: GRAB_MODE.Sync,
    keyboardMode: GRAB_MODE.Async,
    confineTo: 0,
    cursor: 0,
    ownerEvents: 0,
  })
  state.input.pointer.x = 120
  state.input.pointer.y = 130
  client.out.length = 0
  target.out.length = 0

  button(state, 1, true)
  assert.equal(client.out.filter((bytes) => bytes[0] === 4).length, 1, 'the grab owner owns the frozen press')
  assert.equal(xi2_events(target, XINPUT_EVENT.ButtonPress).length, 0, 'the XI2 client waits for the replay')

  allow_events(state, client, ALLOW.ReplayPointer)
  const press = xi2_events(target, XINPUT_EVENT.ButtonPress)
  assert.equal(press.length, 1, 'ReplayPointer delivers the press as XI2')
  assert.deepEqual(xi2_fields(press[0]), {
    detail: 1, rootX: 120, rootY: 130, eventX: 20, eventY: 30, event: window.id, buttons: 0,
  }, 'the replayed press carries the pre-press mask')
  assert.equal(active_pointer(state)?.implicit, true, 'the replayed press starts the implicit grab')

  target.out.length = 0
  motion(state, 180, 190)
  const moved = xi2_events(target, XINPUT_EVENT.Motion)
  assert.equal(moved.length, 1, 'motion follows the replayed implicit grab')
  assert.equal(xi2_fields(moved[0]).buttons, XI_BUTTON1, 'the drag reports button 1 held')

  target.out.length = 0
  button(state, 1, false)
  assert.equal(xi2_events(target, XINPUT_EVENT.ButtonRelease).length, 1, 'the release reaches the client')
  assert.equal(active_pointer(state), null, 'the replayed implicit grab ends on release')
})
