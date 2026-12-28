import { test, assert } from 'test:runner'
import {
  ACCELERATOR_FLAG,
  EVENT,
  FOCUS,
  MODIFIER,
  OPCODE,
  REPARENT_NOTIFY,
  SELECTION_CLEAR,
  XEMBED,
  activate_accelerator,
  apply_event,
  create_dock_model,
  embedded_notify,
  focus_in,
  focus_message,
  focus_next,
  focus_out,
  focus_prev,
  grab_key,
  modality_off,
  modality_on,
  parse_setup_depths,
  parse_xembed_info,
  parse_xembed_message,
  register_accelerator,
  request_focus,
  resolve_tray_visual,
  tray_visual_of,
  tray_balloon_opcode,
  tray_cancel_opcode,
  tray_message_data_chunks,
  tray_opcode_message,
  tray_request,
  unregister_accelerator,
  ungrab_key,
  window_activate,
  window_deactivate,
  xembed_data,
  xembed_info_values,
  xembed_request,
} from '../src/tray/xembed.js'
import { client_message, parse_event } from 'rt:x11/wire.js'

const OPCODE_ATOM = 0x1234
const DOCK_WINDOW = 0x55
const atoms = { _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM }

const opcode_event = (opcode, window) =>
  parse_event(client_message({ window: DOCK_WINDOW, type: OPCODE_ATOM, format: 32, data: [0, opcode, window, 0, 0] }))

const notify = (type, window) => {
  const packet = new Uint8Array(32)
  packet[0] = type
  new DataView(packet.buffer).setUint32(8, window, true)
  return parse_event(packet)
}

test('xembed info encodes and decodes version, flags and the mapped bit', () => {
  assert.deepEqual(xembed_info_values({ mapped: true }), [0, 1])
  assert.deepEqual(xembed_info_values({ mapped: false }), [0, 0])
  assert.deepEqual(xembed_info_values({ version: 2, flags: 2, mapped: true }), [2, 3])
  assert.deepEqual(parse_xembed_info(null), { version: 0, flags: 1, mapped: true, present: false })
  assert.deepEqual(parse_xembed_info([]), { version: 0, flags: 1, mapped: true, present: false })
  assert.deepEqual(parse_xembed_info([0, 0]), { version: 0, flags: 0, mapped: false, present: true })
  assert.deepEqual(parse_xembed_info([1, 1]), { version: 1, flags: 1, mapped: true, present: true })
  assert.equal(parse_xembed_info('bogus'), null)
})

test('xembed messages round-trip timestamp, opcode, detail and data words', () => {
  const data = xembed_data({ timestamp: 10, opcode: XEMBED.FOCUS_IN, detail: FOCUS.FIRST, data1: 4, data2: 5 })
  assert.deepEqual(data, [10, 4, 1, 4, 5])
  assert.deepEqual(parse_xembed_message(data), {
    timestamp: 10, opcode: 4, detail: 1, data1: 4, data2: 5,
  })
  assert.equal(parse_xembed_message([1, 2]), null)
  assert.deepEqual(embedded_notify({ timestamp: 7, embedder: 0x44 }), [7, XEMBED.EMBEDDED_NOTIFY, 0, 0x44, 0])
  assert.deepEqual(window_activate({ timestamp: 8 }), [8, XEMBED.WINDOW_ACTIVATE, 0, 0, 0])
  assert.deepEqual(window_deactivate({ timestamp: 9 }), [9, XEMBED.WINDOW_DEACTIVATE, 0, 0, 0])
  assert.deepEqual(focus_message({ timestamp: 3, kind: XEMBED.FOCUS_OUT, detail: FOCUS.LAST }), [3, 5, 2, 0, 0])
  assert.equal(XEMBED.REGISTER_ACCELERATOR, 12)
})

test('the system tray opcode request decodes opcode and window', () => {
  const event = opcode_event(OPCODE.REQUEST_DOCK, 0x200001)
  assert.deepEqual(tray_request(event, atoms), { opcode: 0, window: 0x200001 })
  assert.equal(tray_request(event, {}), null)
  assert.equal(tray_request(null, atoms), null)
})

test('overflow refuses an invisible slot and reflow hides excess icons', () => {
  const model = create_dock_model({ width: 48, height: 24 })
  assert.deepEqual(model.dock(0x1), { x: 0, width: 24 })
  assert.deepEqual(model.dock(0x2), { x: 24, width: 24 })
  assert.equal(model.dock(0x3), null, 'a full dock never returns a zero-width slot')
  assert.equal(model.overflow(), 0)
  const model2 = create_dock_model({ width: 96, height: 24 })
  model2.dock(0x1)
  model2.dock(0x2)
  model2.dock(0x3)
  const layout = model2.reflow({ width: 48, height: 24 })
  assert.equal(layout.length, 2)
  assert.equal(model2.overflow(), 1)
  assert.deepEqual(model2.overflow_icons(), [0x3])
  assert.deepEqual(model2.slots(), [{ x: 0, width: 24 }, { x: 24, width: 24 }])
  const grown = model2.reflow({ width: 96, height: 24 })
  assert.equal(grown.length, 3)
  assert.equal(model2.overflow(), 0)
  assert.equal(model2.dock_height(), 24)
})

test('selection clear stops docking and returns the released icons', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  assert.equal(model.selection_owned(), true)
  const effect = apply_event(model, { type: SELECTION_CLEAR, window: DOCK_WINDOW }, atoms)
  assert.deepEqual(effect, { type: 'selection_clear', windows: [0x1, 0x2] })
  assert.equal(model.selection_owned(), false)
  assert.equal(model.released, true)
  assert.equal(model.dock(0x3), null)
  assert.equal(model.overflow(), 0)
})

test('property notify and unmap/destroy events classify as before', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  assert.equal(apply_event(model, notify(28, 0x1), atoms), null, 'PropertyNotify leaves the icon docked')
  assert.deepEqual(apply_event(model, notify(18, 0x1), atoms), { type: 'remove', window: 0x1 })
  assert.deepEqual(model.icons(), [])
})

const XEMBED_ATOM = 0x2222
const DATA_ATOM = 0x3333
const XEMBED_ATOMS = { _XEMBED: XEMBED_ATOM, _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM }
const MESSAGE_ATOMS = {
  _NET_SYSTEM_TRAY_OPCODE: OPCODE_ATOM,
  _NET_SYSTEM_TRAY_MESSAGE_DATA: DATA_ATOM,
}

const xembed_event = (data) =>
  parse_event(client_message({ window: DOCK_WINDOW, type: XEMBED_ATOM, format: 32, data }))

const unmap_event = (window, from_configure = 0) => {
  const packet = new Uint8Array(32)
  packet[0] = 18
  new DataView(packet.buffer).setUint32(8, window, true)
  packet[12] = from_configure
  return parse_event(packet)
}

test('every XEmbed message encodes its opcode, detail and data words', () => {
  assert.deepEqual(request_focus({ timestamp: 1 }), [1, XEMBED.REQUEST_FOCUS, 0, 0, 0])
  assert.deepEqual(focus_in({ timestamp: 2, detail: FOCUS.FIRST }), [2, XEMBED.FOCUS_IN, 1, 0, 0])
  assert.deepEqual(focus_out({ timestamp: 3 }), [3, XEMBED.FOCUS_OUT, 0, 0, 0])
  assert.deepEqual(focus_next({ timestamp: 4 }), [4, XEMBED.FOCUS_NEXT, 0, 0, 0])
  assert.deepEqual(focus_prev({ timestamp: 5 }), [5, XEMBED.FOCUS_PREV, 0, 0, 0])
  assert.deepEqual(grab_key({ timestamp: 6, keycode: 38 }), [6, XEMBED.GRAB_KEY, 0, 38, 0])
  assert.deepEqual(ungrab_key({ timestamp: 7, keycode: 38 }), [7, XEMBED.UNGRAB_KEY, 0, 38, 0])
  assert.deepEqual(modality_on({ timestamp: 8 }), [8, XEMBED.MODALITY_ON, 0, 0, 0])
  assert.deepEqual(modality_off({ timestamp: 9 }), [9, XEMBED.MODALITY_OFF, 0, 0, 0])
  assert.deepEqual(
    register_accelerator({ timestamp: 10, id: 7, keysym: 0x61, modifiers: MODIFIER.CONTROL | MODIFIER.ALT }),
    [10, XEMBED.REGISTER_ACCELERATOR, 7, 0x61, 6],
  )
  assert.deepEqual(unregister_accelerator({ timestamp: 11, id: 7 }), [11, XEMBED.UNREGISTER_ACCELERATOR, 7, 0, 0])
  assert.deepEqual(
    activate_accelerator({ timestamp: 12, id: 7, flags: ACCELERATOR_FLAG.OVERLOADED }),
    [12, XEMBED.ACTIVATE_ACCELERATOR, 7, 1, 0],
  )
})

test('xembed_request decodes _XEMBED messages and parse_xembed_info reads property replies', () => {
  const event = xembed_event(focus_in({ timestamp: 42, detail: FOCUS.LAST }))
  assert.deepEqual(xembed_request(event, XEMBED_ATOMS), {
    timestamp: 42, opcode: XEMBED.FOCUS_IN, detail: FOCUS.LAST, data1: 0, data2: 0,
  })
  assert.equal(xembed_request(opcode_event(OPCODE.REQUEST_DOCK, 0x200001), XEMBED_ATOMS), null)
  assert.deepEqual(parse_xembed_info({ values: [1, 0] }), {
    version: 1, flags: 0, mapped: false, present: true,
  })
})

test('the dock model stores _XEMBED_INFO and rejects self, zero and duplicate windows', () => {
  const model = create_dock_model({ width: 96, height: 24, self: DOCK_WINDOW })
  assert.equal(model.dock(DOCK_WINDOW), null, 'a dock cannot embed itself')
  assert.equal(model.dock(0), null)
  assert.deepEqual(model.dock(0x1), { x: 0, width: 24 })
  assert.deepEqual(model.icon_info(0x1), { version: 0, flags: 1, mapped: true, present: false })
  model.set_icon_info(0x1, { values: [1, 0] })
  assert.deepEqual(model.icon_info(0x1), { version: 1, flags: 0, mapped: false, present: true })
  assert.equal(model.dock(0x1), null, 'duplicate docking is rejected')
})

test('focus state tracks the current icon and tabs forward and backward', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  model.dock(0x3)
  assert.equal(model.focused(), null)
  assert.deepEqual(model.focus(0x2, FOCUS.FIRST), {
    type: 'focus_in', window: 0x2, detail: FOCUS.FIRST, previous: null,
  })
  assert.equal(model.focused(), 0x2)
  assert.deepEqual(model.focus_next(0x2, 1), {
    type: 'focus_in', window: 0x3, detail: FOCUS.FIRST, previous: 0x2,
  })
  assert.deepEqual(model.focus_next(0x3, 1), {
    type: 'focus_in', window: 0x1, detail: FOCUS.FIRST, previous: 0x3,
  })
  assert.deepEqual(model.focus_next(0x1, -1), {
    type: 'focus_in', window: 0x3, detail: FOCUS.LAST, previous: 0x1,
  })
  assert.equal(model.blur(0x2), null)
  assert.deepEqual(model.blur(), { type: 'focus_out', window: 0x3 })
  assert.equal(model.focused(), null)
})

test('incoming _XEMBED messages route focus, modality, key grabs and accelerators', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  const request = apply_event(model, xembed_event(request_focus({ timestamp: 5 })), XEMBED_ATOMS)
  assert.equal(request.type, 'request_focus')
  assert.equal(request.window, 0x1)
  assert.equal(model.focused(), 0x1)
  const next = apply_event(model, xembed_event(focus_next({ timestamp: 6 })), XEMBED_ATOMS)
  assert.equal(next.type, 'focus_in')
  assert.equal(next.window, 0x2)
  assert.equal(model.focused(), 0x2)
  assert.deepEqual(apply_event(model, xembed_event(modality_on({ timestamp: 7 })), XEMBED_ATOMS), {
    type: 'modality', window: 0x2, on: true,
  })
  assert.equal(model.is_modal(0x2), true)
  apply_event(model, xembed_event(modality_off({ timestamp: 8 })), XEMBED_ATOMS)
  assert.equal(model.is_modal(0x2), false)
  assert.deepEqual(apply_event(model, xembed_event(grab_key({ timestamp: 9, keycode: 38 })), XEMBED_ATOMS), {
    type: 'grab_key', window: 0x2, keycode: 38,
  })
  assert.deepEqual(model.grabbed_keys(0x2), [38])
  apply_event(model, xembed_event(ungrab_key({ timestamp: 10, keycode: 38 })), XEMBED_ATOMS)
  assert.deepEqual(model.grabbed_keys(0x2), [])
  assert.deepEqual(
    apply_event(model, xembed_event(register_accelerator({
      timestamp: 11, id: 4, keysym: 0x62, modifiers: MODIFIER.CONTROL,
    })), XEMBED_ATOMS),
    { type: 'register_accelerator', window: 0x2, id: 4, keysym: 0x62, modifiers: MODIFIER.CONTROL },
  )
  assert.deepEqual(model.accelerator_list(0x2), [
    { id: 4, keysym: 0x62, modifiers: MODIFIER.CONTROL },
  ])
  const unregistered = apply_event(model, xembed_event(unregister_accelerator({ timestamp: 12, id: 4 })), XEMBED_ATOMS)
  assert.equal(unregistered.removed, true)
  assert.deepEqual(model.accelerator_list(0x2), [])
})

test('activation changes once and reports the windows to notify', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  const on = model.set_active(true)
  assert.deepEqual({ type: on.type, windows: on.windows, changed: on.changed }, {
    type: 'activate', windows: [0x1, 0x2], changed: true,
  })
  assert.equal(model.is_active(), true)
  assert.equal(model.set_active(true).changed, false)
  const off = model.set_active(false)
  assert.equal(off.type, 'deactivate')
  assert.equal(off.changed, true)
  assert.deepEqual(off.windows, [0x1, 0x2])
})

test('message mode counts per window and reassembles balloon data', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  assert.equal(apply_event(model, opcode_event(OPCODE.BEGIN_MESSAGE, 0x1), MESSAGE_ATOMS).count, 1)
  const text = 'hello tray balloon, longer than twenty bytes'
  const length = new TextEncoder().encode(text).length
  const begin = parse_event(client_message({
    window: DOCK_WINDOW,
    type: OPCODE_ATOM,
    format: 32,
    data: tray_balloon_opcode({ timestamp: 1, timeout: 5000, length, id: 9 }),
  }))
  apply_event(model, begin, MESSAGE_ATOMS)
  const chunks = tray_message_data_chunks(text)
  assert.equal(chunks.length, 3)
  let completed = null
  for (const chunk of chunks) {
    const event = parse_event(client_message({
      window: DOCK_WINDOW,
      type: DATA_ATOM,
      format: 8,
      data: chunk,
    }))
    completed = apply_event(model, event, MESSAGE_ATOMS)
  }
  assert.deepEqual(completed, { type: 'balloon', window: DOCK_WINDOW, id: 9, timeout: 5000, text })
  const stray = parse_event(client_message({
    window: DOCK_WINDOW, type: DATA_ATOM, format: 8, data: [65, 66],
  }))
  assert.equal(apply_event(model, stray, MESSAGE_ATOMS), null, 'mailbox data without a begin is ignored')
  assert.equal(model.balloon_count(), 0)
  model.begin_balloon(0x1, { timeout: 0, length: 4, id: 3 })
  assert.equal(model.message_data(0x1, [65]), null)
  assert.equal(model.cancel_balloon(0x1, 3), true)
  assert.equal(model.balloon_count(), 0)
  assert.deepEqual(tray_balloon_opcode({ timestamp: 1, timeout: 2, length: 3, id: 4 }), [1, 1, 2, 3, 4])
  assert.deepEqual(tray_cancel_opcode({ timestamp: 1, id: 4 }), [1, 2, 4, 0, 0])
  assert.deepEqual(tray_message_data_chunks('abcdefghijklmnopqrstuvwxyz'), [
    Array.from(new TextEncoder().encode('abcdefghijklmnopqrst')),
    Array.from(new TextEncoder().encode('uvwxyz')),
  ])
  const full = tray_opcode_message(
    parse_event(client_message({ window: DOCK_WINDOW, type: OPCODE_ATOM, data: [1, 1, 9, 2, 3] })),
    MESSAGE_ATOMS,
  )
  assert.deepEqual(full, { timestamp: 1, opcode: 1, window: 9, data1: 2, data2: 3 })
})

test('overflow policies shrink slots or park hidden icons without a zero-width slot', () => {
  const shrink = create_dock_model({ width: 48, height: 24, overflow: 'shrink' })
  assert.deepEqual(shrink.dock(0x1), { x: 0, width: 24 })
  assert.deepEqual(shrink.dock(0x2), { x: 24, width: 24 })
  assert.deepEqual(shrink.dock(0x3), { x: 32, width: 16 })
  assert.deepEqual(shrink.slots(), [{ x: 0, width: 16 }, { x: 16, width: 16 }, { x: 32, width: 16 }])
  assert.equal(shrink.overflow(), 0)
  assert.equal(shrink.overflow_policy(), 'shrink')
  const hide = create_dock_model({ width: 48, height: 24, overflow: 'hide' })
  assert.deepEqual(hide.dock(0x1), { x: 0, width: 24 })
  assert.deepEqual(hide.dock(0x2), { x: 24, width: 24 })
  const parked = hide.dock(0x3)
  assert.equal(parked.hidden, true)
  assert.equal(parked.width, 0)
  assert.deepEqual(hide.overflow_icons(), [0x3])
  assert.deepEqual(hide.slots(), [{ x: 0, width: 24 }, { x: 24, width: 24 }])
  assert.equal(hide.reflow({ width: 96, height: 24 }).length, 3)
  assert.equal(hide.overflow(), 0)
  const narrow = create_dock_model({ width: 8, height: 24 })
  assert.deepEqual(narrow.dock(0x1), { x: 0, width: 8 })
  assert.equal(narrow.dock(0x2), null)
})

test('the dock visual resolver picks the setup depth-32 TrueColor visual', () => {
  const reply = new Uint8Array(40 + 40 + 16 + 72)
  reply[0] = 1
  reply[28] = 1
  const view = new DataView(reply.buffer)
  view.setUint16(24, 0, true)
  reply[29] = 0
  const screen = 40
  reply[screen + 39] = 2
  let at = screen + 40
  reply[at] = 24
  view.setUint16(at + 2, 1, true)
  at += 8
  view.setUint32(at, 0x21, true)
  reply[at + 4] = 4
  at += 24
  reply[at] = 32
  view.setUint16(at + 2, 1, true)
  at += 8
  view.setUint32(at, 0x23, true)
  reply[at + 4] = 4
  const parsed = parse_setup_depths(reply)
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.depths.map((entry) => entry.depth), [24, 32])
  assert.equal(parsed.depths[1].visuals[0].id, 0x23)
  assert.equal(tray_visual_of({ visual: 0x21, setup: reply }), 0x23)
  assert.equal(tray_visual_of({ visual: 0x21, argb_visual: 0x44 }), 0x44)
  assert.equal(tray_visual_of({ visual: 0x21 }), 0x21)
  assert.deepEqual(resolve_tray_visual({ visual: 0x21, depth: 24, setup: reply }), {
    visual: 0x23, depth: 32, argb: true,
  })
  assert.deepEqual(resolve_tray_visual({ visual: 0x21, depth: 24 }), {
    visual: 0x21, depth: 24, argb: false,
  })
  assert.equal(parse_setup_depths(Uint8Array.from([0])).ok, false)
})

test('incoming focus messages blur and modal icons win focus requests', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  apply_event(model, xembed_event(focus_in({ timestamp: 1, detail: FOCUS.FIRST })), XEMBED_ATOMS)
  assert.equal(model.focused(), 0x1)
  apply_event(model, xembed_event(xembed_data({ timestamp: 2, opcode: XEMBED.MODALITY_ON, data1: 0x2 })), XEMBED_ATOMS)
  assert.equal(model.is_modal(0x2), true)
  const requested = apply_event(model, xembed_event(request_focus({ timestamp: 3, data1: 0x1 })), XEMBED_ATOMS)
  assert.equal(requested.window, 0x2, 'the modal window takes focus')
  assert.equal(model.focused(), 0x2)
  const out = apply_event(model, xembed_event(focus_out({ timestamp: 4 })), XEMBED_ATOMS)
  assert.equal(out.type, 'focus_out')
  assert.equal(out.window, 0x2)
  assert.equal(model.focused(), null)
  apply_event(model, xembed_event(xembed_data({ timestamp: 5, opcode: XEMBED.MODALITY_OFF, data1: 0x2 })), XEMBED_ATOMS)
  assert.equal(model.is_modal(0x2), false)
})

test('an icon can undock and re-dock without stale info or a ghost slot', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  assert.deepEqual(model.dock(0x1), { x: 0, width: 24 })
  model.set_icon_info(0x1, { values: [1, 0] })
  model.expect_unmap(0x1)
  assert.equal(model.undock(0x1), true)
  assert.deepEqual(model.icons(), [])
  assert.equal(model.consume_unmap(0x1), false)
  assert.deepEqual(model.dock(0x1), { x: 0, width: 24 })
  assert.equal(model.icon_info(0x1).present, false)
  assert.deepEqual(model.slots(), [{ x: 0, width: 24 }])
})

test('reflow follows height changes and compact overflow keeps every window addressable', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  model.dock(0x3)
  assert.equal(model.capacity(), 4)
  const tall = model.reflow({ height: 32 })
  assert.equal(model.dock_height(), 32)
  assert.equal(model.capacity(), 3)
  assert.equal(tall.length, 3)
  assert.deepEqual(model.layout()[0].slot, { x: 0, width: 32 })
  const hide = create_dock_model({ width: 48, height: 24, overflow: 'hide' })
  hide.dock(0x1)
  hide.dock(0x2)
  const parked = hide.dock(0x3)
  assert.equal(parked.hidden, true)
  assert.equal(hide.overflow(), 1)
  assert.deepEqual(hide.overflow_icons(), [0x3])
})

test('reparent and internal unmap noise is tolerated while client unmap still removes', () => {
  const model = create_dock_model({ width: 96, height: 24, self: DOCK_WINDOW })
  model.dock(0x1)
  model.dock(0x2)
  assert.equal(apply_event(model, unmap_event(0x1, 1), atoms), null)
  assert.deepEqual(model.icons(), [0x1, 0x2])
  assert.equal(model.expect_unmap(0x1), true)
  assert.equal(apply_event(model, unmap_event(0x1, 0), atoms), null)
  assert.deepEqual(model.icons(), [0x1, 0x2])
  assert.deepEqual(apply_event(model, unmap_event(0x1, 0), atoms), { type: 'remove', window: 0x1 })
  model.dock(0x1)
  model.set_icon_info(0x1, { values: [0, 0] })
  assert.equal(apply_event(model, unmap_event(0x1, 0), atoms), null, 'unmapped flag suppresses the manager unmap')
  model.set_icon_info(0x1, { values: [0, 1] })
  assert.equal(apply_event(model, { type: REPARENT_NOTIFY, window: 0x1, parent: DOCK_WINDOW }, atoms), null)
  assert.deepEqual(apply_event(model, { type: REPARENT_NOTIFY, window: 0x1, parent: 0x100 }, atoms), {
    type: 'remove', window: 0x1,
  })
  assert.deepEqual(apply_event(model, { type: EVENT.DESTROY_NOTIFY, window: 0x2 }, atoms), {
    type: 'remove', window: 0x2,
  })
})
