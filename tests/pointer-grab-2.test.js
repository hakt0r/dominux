// pointer-grab — an active pointer grab owns the button press, names the window
// under the pointer in `child`, and carries the grab cursor. xkill reads exactly
// that child field to decide which client to kill.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ALLOW, CORE, EVENT, EVENT_MASK, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { XTEST_FAKE_INPUT } from 'rt:x11/server/protocol/xtest.js'
import { create_client } from '../src/server/connection.js'
import { release_client_grabs } from 'rt:x11/server/grabs.js'
import { allow_events, button, motion, warp } from '../src/server/input.js'
import { set_event_mask } from 'rt:x11/server/windows.js'
import { request, send, u16, u32 } from './wire.js'
import {
  add_observer,
  add_window,
  crossing_mask,
  crossings,
  fake_input,
  fields_of,
  grab_pointer_on_root,
  place,
  press,
  scene,
  ungrab,
  view_of,
} from './pointer-grab-helpers.js'

await test('the picked child and QueryTree agree, so a frame walk reaches the real client', () => {
  const { state, client, other, target } = scene()
  const wm = create_client(state, 0, 'wm')
  const frame = add_window(state, wm, wm.base | 7, { x: 100, y: 100 })
  frame.children.push(target.id)
  target.parent = frame.id
  target.x = 0
  target.y = 0
  grab_pointer_on_root(state, client, { mode: 0 })
  allow_events(state, client, ALLOW.SyncPointer)
  fake_input(state, client, XTEST_FAKE_INPUT.MotionNotify, 0, 150, 150)
  const picked = fields_of(press(state, client)).child
  assert.equal(picked, frame.id, 'the press names the frame, the immediate child of root')
  const pointer = view_of(send(state, client, request(CORE.QueryPointer, 0, [...u32(ROOT_WINDOW)])).bytes)
  assert.equal(pointer.getUint32(12, true), frame.id, 'QueryPointer agrees with the event child')
  const tree = view_of(send(state, client, request(CORE.QueryTree, 0, [...u32(picked)])).bytes)
  assert.equal(tree.getUint32(8, true), ROOT_WINDOW, 'the frame root is the screen root')
  assert.equal(tree.getUint32(12, true), ROOT_WINDOW, 'the frame parent is the screen root')
  assert.equal(tree.getUint32(32, true), target.id, 'the frame lists the client window')
  send(state, client, request(CORE.KillClient, 0, [...u32(target.id)]))
  assert.equal(other.closed, true, 'the client window resolves to its owner')
  assert.equal(wm.closed, false, 'the window manager survives')
})

await test('grab and ungrab emit Grab and Ungrab crossings while a core grab masks physical ones', () => {
  const { state, client, other, target } = scene()
  const outside = add_window(state, other, other.base | 6, { x: 400, y: 100 })
  const observer = add_observer(state)
  place(state, 150, 150)
  for (const window of [state.resources.get(ROOT_WINDOW), target, outside]) {
    set_event_mask(window, observer, crossing_mask)
  }
  observer.out.length = 0

  grab_pointer_on_root(state, client)
  assert.deepEqual(crossings(observer), [
    { type: EVENT.LeaveNotify, detail: NOTIFY_DETAIL.Ancestor, event: target.id, child: 0, mode: NOTIFY_MODE.Grab },
    { type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Inferior, event: ROOT_WINDOW, child: 0, mode: NOTIFY_MODE.Grab },
  ], 'the grab crosses from the physical window to the grab window')
  assert.equal(state.input.pointer.window, target.id, 'the pointer still tracks the physical window under the grab')

  motion(state, 450, 150)
  assert.deepEqual(crossings(observer), [], 'the core grab mask omits Enter and Leave')
  assert.equal(state.input.pointer.window, outside.id, 'motion follows the physical window under the grab')

  ungrab(state, client)
  assert.deepEqual(crossings(observer), [
    {
      type: EVENT.LeaveNotify,
      detail: NOTIFY_DETAIL.Inferior,
      event: ROOT_WINDOW,
      child: outside.id,
      mode: NOTIFY_MODE.Ungrab,
    },
    { type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Ancestor, event: outside.id, child: 0, mode: NOTIFY_MODE.Ungrab },
  ], 'ungrab crosses back to the physical window')
  assert.equal(state.input.pointer.window, outside.id, 'the tracked pointer stays on the physical window')
})

await test('releasing a closed client grab emits Ungrab crossings back to the physical window', () => {
  const { state, client, target } = scene()
  const observer = add_observer(state)
  place(state, 150, 150)
  set_event_mask(state.resources.get(ROOT_WINDOW), observer, crossing_mask)
  set_event_mask(target, observer, crossing_mask)
  observer.out.length = 0
  grab_pointer_on_root(state, client)
  observer.out.length = 0

  client.closed = true
  release_client_grabs(state, client)
  assert.deepEqual(crossings(observer), [
    {
      type: EVENT.LeaveNotify,
      detail: NOTIFY_DETAIL.Inferior,
      event: ROOT_WINDOW,
      child: target.id,
      mode: NOTIFY_MODE.Ungrab,
    },
    { type: EVENT.EnterNotify, detail: NOTIFY_DETAIL.Ancestor, event: target.id, child: 0, mode: NOTIFY_MODE.Ungrab },
  ], 'client teardown restores the target with Ungrab mode')
})

await test('an active pointer grab confines motion and warp to the confineTo content rect', () => {
  const { state, client, other } = scene()
  const confine = add_window(state, other, other.base | 7, { x: 320, y: 320, width: 40, height: 30 })
  grab_pointer_on_root(state, client, { confineTo: confine.id })
  assert.deepEqual(
    [state.input.pointer.x, state.input.pointer.y],
    [320, 320],
    'activation warps the pointer into the confine rect',
  )

  motion(state, 500, 500)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [359, 349], 'motion clamps to the far corner')
  motion(state, 100, 100)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [320, 320], 'motion clamps to the near corner')
  warp(state, 10, 10)
  assert.deepEqual([state.input.pointer.x, state.input.pointer.y], [320, 320], 'warp clamps to the same content rect')
})

await test('a grabbed pointer follows ButtonNMotion selection while a button is held', () => {
  const { state, client } = scene()
  grab_pointer_on_root(state, client, { mask: EVENT_MASK.PointerMotion })
  motion(state, 160, 150)
  assert.equal(client.out.filter((bytes) => bytes[0] === 6).length, 1, 'buttonless motion matches PointerMotion')
  client.out.length = 0

  button(state, 1, true)
  client.out.length = 0
  motion(state, 170, 150)
  assert.equal(
    client.out.filter((bytes) => bytes[0] === 6).length,
    1,
    'PointerMotion receives held-button motion as on Xorg',
  )

  send(
    state,
    client,
    request(CORE.ChangeActivePointerGrab, 0, [...u32(0), ...u32(0), ...u16(EVENT_MASK.Button1Motion), 0, 0]),
  )
  client.out.length = 0
  motion(state, 180, 150)
  assert.equal(
    client.out.filter((bytes) => bytes[0] === 6).length,
    1,
    'Button1Motion receives motion while button 1 is held',
  )

  send(
    state,
    client,
    request(CORE.ChangeActivePointerGrab, 0, [...u32(0), ...u32(0), ...u16(EVENT_MASK.Button2Motion), 0, 0]),
  )
  client.out.length = 0
  motion(state, 190, 150)
  assert.equal(
    client.out.filter((bytes) => bytes[0] === 6).length,
    0,
    'Button2Motion alone ignores motion while only button 1 is held',
  )
})

await test('an interactive xkill-style pick kills the client owning the picked window', () => {
  const { state, client, other, target } = scene()
  grab_pointer_on_root(state, client, { mode: 0 })
  allow_events(state, client, ALLOW.SyncPointer)
  fake_input(state, client, XTEST_FAKE_INPUT.MotionNotify, 0, 150, 150)
  const picked = fields_of(press(state, client)).child
  assert.equal(picked, target.id, 'the press names the window under the pointer')
  fake_input(state, client, XTEST_FAKE_INPUT.ButtonRelease, 1)
  send(state, client, request(CORE.KillClient, 0, [...u32(picked)]))
  assert.equal(other.closed, true, 'KillClient resolved the picked window to its owner')
  assert.equal(client.closed, false, 'the killer survives')
})
