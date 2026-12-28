import { assert, test } from 'test:runner'
import {
  apply_event,
  create_dock_model,
  EVENT,
  FOCUS,
  focus_in,
  focus_out,
  OPCODE,
  parse_setup_depths,
  REPARENT_NOTIFY,
  request_focus,
  resolve_tray_visual,
  tray_balloon_opcode,
  tray_cancel_opcode,
  tray_message_data_chunks,
  tray_opcode_message,
  tray_visual_of,
  XEMBED,
  xembed_data,
} from '../src/tray/xembed.js'
import { client_message, parse_event } from 'rt:x11/wire.js'
import {
  atoms,
  DATA_ATOM,
  DOCK_WINDOW,
  MESSAGE_ATOMS,
  notify,
  OPCODE_ATOM,
  opcode_event,
  unmap_event,
  XEMBED_ATOMS,
  xembed_event,
} from './tray-xembed-helpers.js'

test('activation changes once and reports the windows to notify', () => {
  const model = create_dock_model({ width: 96, height: 24 })
  model.dock(0x1)
  model.dock(0x2)
  const on = model.set_active(true)
  assert.deepEqual({ type: on.type, windows: on.windows, changed: on.changed }, {
    type: 'activate',
    windows: [0x1, 0x2],
    changed: true,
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
    window: DOCK_WINDOW,
    type: DATA_ATOM,
    format: 8,
    data: [65, 66],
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
    visual: 0x23,
    depth: 32,
    argb: true,
  })
  assert.deepEqual(resolve_tray_visual({ visual: 0x21, depth: 24 }), {
    visual: 0x21,
    depth: 24,
    argb: false,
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
    type: 'remove',
    window: 0x1,
  })
  assert.deepEqual(apply_event(model, { type: EVENT.DESTROY_NOTIFY, window: 0x2 }, atoms), {
    type: 'remove',
    window: 0x2,
  })
})
