// pointer-enter — core EnterNotify/LeaveNotify and XI2 crossing semantics for
// ancestor, descendant and sibling transitions, plus focus and event order.

import { CORE, EVENT, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { XINPUT, XINPUT_EVENT } from 'rt:x11/server/protocol/xinput.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { create_client } from '../src/server/connection.js'
import { named_body, open_client, request, send, u16, u32 } from './wire.js'

const SLOT = 65536
const CROSS_MASK = EVENT_MASK.EnterWindow | EVENT_MASK.LeaveWindow
const ALL_MASTER = 1

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const major_of = (state, client) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body('XInputExtension'))).bytes[9]

const mask_entry = (deviceid, mask) => [...u16(deviceid), ...u16(1), ...u32(mask)]

const select_xi = (state, client, major, windowId, mask) =>
  send(
    state,
    client,
    request(major, XINPUT.XISelectEvents, [...u32(windowId), ...u16(1), ...u16(0), ...mask_entry(ALL_MASTER, mask)]),
  )

const add_window = (state, client, parent, id, box, mapped = true) => {
  const record = create_window(state, client, parent, id, {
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
  record.mapped = mapped
  return record
}

const observer = (state) => {
  const client = create_client(state, 0, 'observer')
  client.setupDone = true
  return client
}

const select = (observerClient, window, mask = CROSS_MASK) => set_event_mask(window, observerClient, mask)

const place = (state, x, y) => {
  state.input.pointer.x = x
  state.input.pointer.y = y
  state.hooks.input.sync_pointer_focus(state)
}

const parse_crossing = (bytes) => {
  const v = view(bytes)
  return {
    type: bytes[0],
    detail: bytes[1],
    root: v.getUint32(8, true),
    event: v.getUint32(12, true),
    child: v.getUint32(16, true),
    rootX: v.getInt16(20, true),
    rootY: v.getInt16(22, true),
    eventX: v.getInt16(24, true),
    eventY: v.getInt16(26, true),
    state: v.getUint16(28, true),
    mode: bytes[30],
    sameScreen: (bytes[31] & 1) !== 0,
    focus: (bytes[31] & 2) !== 0,
  }
}

const core_crossings = (client) => {
  const events = client.out.filter((bytes) => bytes[0] === EVENT.EnterNotify || bytes[0] === EVENT.LeaveNotify)
    .map(parse_crossing)
  client.out.length = 0
  return events
}

const parse_xi_crossing = (bytes) => {
  const v = view(bytes)
  return {
    type: bytes[0],
    evtype: v.getUint16(8, true),
    deviceid: v.getUint16(10, true),
    sourceid: v.getUint16(16, true),
    mode: bytes[18],
    detail: bytes[19],
    root: v.getUint32(20, true),
    event: v.getUint32(24, true),
    child: v.getUint32(28, true),
    rootX: Math.round(v.getInt32(32, true) / SLOT),
    rootY: Math.round(v.getInt32(36, true) / SLOT),
    eventX: Math.round(v.getInt32(40, true) / SLOT),
    eventY: Math.round(v.getInt32(44, true) / SLOT),
    sameScreen: bytes[48],
    focus: bytes[49],
    buttonsLen: v.getUint16(50, true),
    declared: v.getUint32(4, true),
    length: bytes.length,
  }
}

const xi_crossings = (client) => {
  const events = client.out.filter((bytes) =>
    bytes[0] === 35 &&
    (view(bytes).getUint16(8, true) === XINPUT_EVENT.Enter || view(bytes).getUint16(8, true) === XINPUT_EVENT.Leave)
  )
    .map(parse_xi_crossing)
  client.out.length = 0
  return events
}

const tree = () => {
  const { state, client } = open_client()
  const root = state.resources.get(state.screen.root)
  const parent = add_window(state, client, root, client.base | 0x100, { x: 100, y: 100, width: 300, height: 200 })
  const child = add_window(state, client, parent, client.base | 0x101, { x: 10, y: 20, width: 100, height: 80 })
  return { state, client, root, parent, child }
}

export {
  add_window,
  ALL_MASTER,
  core_crossings,
  CROSS_MASK,
  major_of,
  mask_entry,
  observer,
  parse_crossing,
  parse_xi_crossing,
  place,
  select,
  select_xi,
  SLOT,
  tree,
  view,
  xi_crossings,
}
