// pointer-enter — core EnterNotify/LeaveNotify and XI2 crossing semantics for
// ancestor, descendant and sibling transitions, plus focus and event order.

import { assert, test } from 'test:runner'
import { CORE, EVENT, EVENT_MASK, NOTIFY_DETAIL, NOTIFY_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XI2_EVENT_MASK, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { button, motion } from '../src/server/input.js'
import { request, send, u16, u32 } from './wire.js'
import {
  add_window,
  core_crossings,
  CROSS_MASK,
  major_of,
  observer,
  parse_crossing,
  place,
  select,
  select_xi,
  tree,
  xi_crossings,
} from './pointer-enter-helpers.js'

await test('only windows that selected EnterWindow or LeaveWindow receive crossings', () => {
  const { state, parent, child } = tree()
  place(state, 105, 105)
  const child_only = observer(state)
  const parent_only = observer(state)
  select(child_only, child)
  select(parent_only, parent)

  motion(state, 120, 130)
  assert.deepEqual(core_crossings(child_only).map((event) => [event.type, event.event]), [
    [EVENT.EnterNotify, child.id],
  ], 'the unselected parent sends no Leave')
  assert.deepEqual(core_crossings(parent_only).map((event) => [event.type, event.event]), [
    [EVENT.LeaveNotify, parent.id],
  ], 'the unselected child sends no Enter')
})

await test('the focus flag is true on focus ancestors and their inferiors only', () => {
  const { state, client, root, parent } = tree()
  const sibling = add_window(state, client, root, client.base | 0x120, { x: 500, y: 100, width: 100, height: 100 })
  state.input.keyboard.focus = parent.id
  place(state, 105, 105)
  const seen = observer(state)
  select(seen, parent)
  select(seen, sibling)

  motion(state, 120, 130)
  const inside = core_crossings(seen)
  assert.equal(inside.length, 1, 'only the parent crossing is selected')
  assert.equal(inside[0].event, parent.id, 'the focus window itself left')
  assert.equal(inside[0].focus, true, 'the focused window carries focus True')

  motion(state, 550, 150)
  const leaving = core_crossings(seen)
  assert.deepEqual(leaving.map((event) => [event.event, event.focus]), [
    [parent.id, true],
    [sibling.id, false],
  ], 'a window outside the focus subtree has focus False')
})

await test('XI2 crossings carry real Enter/Leave bodies per event window', () => {
  const { state, client, parent, child } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 105, 105)
  select_xi(state, seen, major, parent.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  select_xi(state, seen, major, child.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  seen.out.length = 0

  motion(state, 120, 130)
  const events = xi_crossings(seen)
  assert.equal(events.length, 2, 'one Leave on the parent and one Enter on the child')
  assert.deepEqual(
    events.map((event) => [
      event.evtype,
      event.event,
      event.detail,
      event.child,
      event.mode,
      event.focus,
      event.eventX,
      event.eventY,
    ]),
    [
      [XINPUT_EVENT.Leave, parent.id, NOTIFY_DETAIL.Inferior, child.id, NOTIFY_MODE.Normal, 0, 20, 30],
      [XINPUT_EVENT.Enter, child.id, NOTIFY_DETAIL.Ancestor, 0, NOTIFY_MODE.Normal, 1, 10, 10],
    ],
    'XI2 detail, child, focus and coordinates match the core crossing',
  )
  assert.ok(events.every((event) => event.length === 76 && event.declared === 11), 'each XIEnterEvent is 76 bytes')
  assert.ok(events.every((event) => event.deviceid === 2 && event.sourceid === 4), 'master/slave pointer ids')
  assert.ok(
    events.every((event) => event.sameScreen === 1 && event.buttonsLen === 1),
    'same screen and one button word',
  )
})

await test('a parent selected for both XI2 masks gets only its own Leave', () => {
  const { state, client, parent } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 105, 105)
  select_xi(state, seen, major, parent.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  seen.out.length = 0

  motion(state, 120, 130)
  const events = xi_crossings(seen)
  assert.equal(events.length, 1, 'no duplicate Enter is sent to the parent')
  assert.equal(events[0].evtype, XINPUT_EVENT.Leave, 'the one event is the Leave')
  assert.equal(events[0].event, parent.id, 'its event window is the parent')
  assert.equal(events[0].detail, NOTIFY_DETAIL.Inferior, 'the Leave is Inferior')
})

await test('XI2 grab and ungrab crossings carry Grab and Ungrab modes through the path', () => {
  const { state, client, root, parent, child } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 120, 130)
  for (const window of [root, parent, child]) {
    select_xi(state, seen, major, window.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  }
  seen.out.length = 0

  send(state, client, request(CORE.GrabPointer, 0, [...u32(root.id), ...u16(0), 1, 1, ...u32(0), ...u32(0), ...u32(0)]))
  const grabbed = xi_crossings(seen)
  assert.deepEqual(grabbed.map((event) => [event.evtype, event.event, event.detail, event.mode]), [
    [XINPUT_EVENT.Leave, child.id, NOTIFY_DETAIL.Ancestor, NOTIFY_MODE.Grab],
    [XINPUT_EVENT.Leave, parent.id, NOTIFY_DETAIL.Virtual, NOTIFY_MODE.Grab],
    [XINPUT_EVENT.Enter, root.id, NOTIFY_DETAIL.Inferior, NOTIFY_MODE.Grab],
  ], 'the grab crosses from the deep child up to the grab window')

  send(state, client, request(CORE.UngrabPointer, 0, u32(0)))
  const released = xi_crossings(seen)
  assert.deepEqual(released.map((event) => [event.evtype, event.event, event.detail, event.mode]), [
    [XINPUT_EVENT.Leave, root.id, NOTIFY_DETAIL.Inferior, NOTIFY_MODE.Ungrab],
    [XINPUT_EVENT.Enter, parent.id, NOTIFY_DETAIL.Virtual, NOTIFY_MODE.Ungrab],
    [XINPUT_EVENT.Enter, child.id, NOTIFY_DETAIL.Ancestor, NOTIFY_MODE.Ungrab],
  ], 'ungrab walks back down to the physical pointer window')
})

await test('entering a window delivers Enter before motion and before a button press', () => {
  const { state, child } = tree()
  const seen = observer(state)
  select(seen, child, CROSS_MASK | EVENT_MASK.PointerMotion | EVENT_MASK.ButtonPress)
  place(state, 105, 105)
  seen.out.length = 0

  motion(state, 120, 130)
  const types = seen.out.map((bytes) => bytes[0])
  assert.deepEqual(types, [EVENT.EnterNotify, EVENT.MotionNotify], 'Enter precedes the motion that caused it')

  motion(state, 105, 105)
  seen.out.length = 0
  state.input.pointer.x = 125
  state.input.pointer.y = 135
  button(state, 1, true)
  const button_types = seen.out.map((bytes) => bytes[0])
  assert.deepEqual(button_types, [EVENT.EnterNotify, EVENT.ButtonPress], 'Enter precedes the button press')
  assert.equal(parse_crossing(seen.out[0]).state, 0, 'the crossing is emitted before the button becomes held')
})

const grab_body = (window, mask) => [
  ...u32(window),
  ...u32(0),
  ...u32(0),
  ...u16(2),
  1,
  1,
  1,
  0,
  ...u16(mask.length),
  ...mask.flatMap(u32),
]

await test('an XI2 grab receives Normal crossings through its grab mask', () => {
  const { state, client, root, parent, child } = tree()
  const seen = observer(state)
  const major = major_of(state, client)
  place(state, 120, 130)
  for (const window of [root, parent, child]) {
    select_xi(state, seen, major, window.id, XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave)
  }
  seen.out.length = 0
  send(
    state,
    client,
    request(major, XINPUT.XIGrabDevice, grab_body(root.id, [XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave])),
  )
  seen.out.length = 0
  client.out.length = 0

  motion(state, 600, 600)
  const grabbed = xi_crossings(client)
  assert.deepEqual(grabbed.map((event) => [event.evtype, event.event, event.mode]), [
    [XINPUT_EVENT.Leave, child.id, NOTIFY_MODE.Normal],
    [XINPUT_EVENT.Leave, parent.id, NOTIFY_MODE.Normal],
    [XINPUT_EVENT.Enter, root.id, NOTIFY_MODE.Normal],
  ], 'the grab owner sees physical crossings the grab mask selects')
  assert.deepEqual(xi_crossings(seen), [], 'window selections do not receive crossed events under an XI2 grab')
})

await test('mapping a window under the pointer during an XI2 grab reports Normal crossings to the grab owner', () => {
  const { state, client, root } = tree()
  const grabber = observer(state)
  const major = major_of(state, client)
  const grab_window = add_window(state, client, root, client.base | 0x130, { x: -100, y: -100, width: 10, height: 10 })
  const popup = add_window(
    state,
    client,
    root,
    client.base | 0x131,
    { x: 100, y: 100, width: 100, height: 100 },
    false,
  )
  place(state, 120, 130)
  const reply = send(state, grabber, request(major, XINPUT.XIGrabDevice,
    grab_body(grab_window.id, [XI2_EVENT_MASK.Enter | XI2_EVENT_MASK.Leave]))).bytes
  assert.equal(reply[8], 0, 'the XI2 grab is installed')
  grabber.out.length = 0

  send(state, client, request(CORE.MapWindow, 0, u32(popup.id)))
  const crossed = xi_crossings(grabber).filter((event) => event.evtype === XINPUT_EVENT.Enter)
  assert.deepEqual(crossed.map((event) => [event.event, event.mode]), [
    [popup.id, NOTIFY_MODE.Normal],
  ], 'the mapped window receives a Normal Enter through the grab mask')
})
