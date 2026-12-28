// pointer-grab — an active pointer grab owns the button press, names the window
// under the pointer in `child`, and carries the grab cursor. xkill reads exactly
// that child field to decide which client to kill.

import { assert } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { CORE, EVENT, EVENT_MASK, GRAB_STATUS } from 'rt:x11/server/protocol/opcodes.js'
import { XTEST, XTEST_FAKE_INPUT } from 'rt:x11/server/protocol/xtest.js'
import { create_client } from '../src/server/connection.js'
import { button } from '../src/server/input.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const BUTTONS = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease
const CURSOR_ID = 0x300001

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const fields_of = (bytes) => {
  const view = view_of(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: view.getUint32(12, true),
    child: view.getUint32(16, true),
    rootX: view.getInt16(20, true),
    eventX: view.getInt16(24, true),
  }
}

const add_window = (state, owner, id, { x = 100, y = 100, width = 200, height = 200 } = {}) => {
  const record = {
    type: 'window',
    id,
    owner: owner.id,
    parent: ROOT_WINDOW,
    children: [],
    x,
    y,
    width,
    height,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { eventMasks: new Map(), cursor: 0, dontPropagate: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(ROOT_WINDOW).children.push(id)
  return record
}

const scene = ({ mask = 0 } = {}) => {
  const { state, client } = open_client()
  const other = create_client(state, 0, 'target')
  other.setupDone = true
  const target = add_window(state, other, other.base | 5)
  if (mask !== 0) target.attributes.eventMasks.set(other.id, mask)
  state.input.pointer.x = 150
  state.input.pointer.y = 150
  return { state, client, other, target }
}

const grab_body = ({ cursor = 0, mode = 1, confineTo = 0, mask = BUTTONS }) => [
  ...u32(ROOT_WINDOW),
  ...u16(mask),
  mode,
  1,
  ...u32(confineTo),
  ...u32(cursor),
  ...u32(0),
]

const grab_pointer_on_root = (state, client, { ownerEvents = 0, ...options } = {}) => {
  const reply = send(state, client, request(CORE.GrabPointer, ownerEvents, grab_body(options))).bytes
  assert.equal(reply[1], GRAB_STATUS.Success, 'the grab is installed')
}

const ungrab = (state, client) => send(state, client, request(CORE.UngrabPointer, 0, [...u32(0)]))

const attach_cursor = (state, client, sourceChar = 34) =>
  state.resources.set(CURSOR_ID, { type: 'cursor', id: CURSOR_ID, owner: client.id, kind: 'glyph', sourceChar })

const fake_input = (state, client, type, detail, x = 0, y = 0) => {
  const major = send(state, client, request(CORE.QueryExtension, 0, named_body('XTEST'))).bytes[9]
  const body = [
    type,
    detail,
    0,
    0,
    ...u32(0),
    ...u32(0),
    ...u32(0),
    ...u32(0),
    ...u16(x),
    ...u16(y),
    ...u32(0),
    ...u32(0),
  ]
  const output = send(state, client, request(major, XTEST.FakeInput, body))
  return output === null ? null : output.bytes
}

const press = (state, client, x = 0, y = 0) => fake_input(state, client, XTEST_FAKE_INPUT.ButtonPress, 1, x, y)

const crossing_mask = EVENT_MASK.EnterWindow | EVENT_MASK.LeaveWindow

const add_observer = (state) => {
  const observer = create_client(state, 0, 'observer')
  observer.setupDone = true
  return observer
}

const crossing_of = (bytes) => {
  const view = view_of(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    event: view.getUint32(12, true),
    child: view.getUint32(16, true),
    mode: bytes[30],
  }
}

const crossings = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === EVENT.EnterNotify || bytes[0] === EVENT.LeaveNotify)
    .map(crossing_of)
  client.out.length = 0
  return events
}

const place = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
  state.hooks.input.sync_pointer_focus(state)
}

export {
  add_observer,
  add_window,
  attach_cursor,
  BUTTONS,
  crossing_mask,
  crossing_of,
  crossings,
  CURSOR_ID,
  fake_input,
  fields_of,
  grab_body,
  grab_pointer_on_root,
  place,
  press,
  scene,
  ungrab,
  view_of,
}
