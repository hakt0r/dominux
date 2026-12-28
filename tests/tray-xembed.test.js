import { assert, test } from 'test:runner'
import {
  ACCELERATOR_FLAG,
  activate_accelerator,
  apply_event,
  create_dock_model,
  embedded_notify,
  FOCUS,
  focus_in,
  focus_message,
  focus_next,
  focus_out,
  focus_prev,
  grab_key,
  modality_off,
  modality_on,
  MODIFIER,
  OPCODE,
  parse_xembed_info,
  parse_xembed_message,
  register_accelerator,
  request_focus,
  SELECTION_CLEAR,
  tray_request,
  ungrab_key,
  unregister_accelerator,
  window_activate,
  window_deactivate,
  XEMBED,
  xembed_data,
  xembed_info_values,
  xembed_request,
} from '../src/tray/xembed.js'
import { atoms, DOCK_WINDOW, notify, opcode_event, XEMBED_ATOMS, xembed_event } from './tray-xembed-helpers.js'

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
    timestamp: 10,
    opcode: 4,
    detail: 1,
    data1: 4,
    data2: 5,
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
    timestamp: 42,
    opcode: XEMBED.FOCUS_IN,
    detail: FOCUS.LAST,
    data1: 0,
    data2: 0,
  })
  assert.equal(xembed_request(opcode_event(OPCODE.REQUEST_DOCK, 0x200001), XEMBED_ATOMS), null)
  assert.deepEqual(parse_xembed_info({ values: [1, 0] }), {
    version: 1,
    flags: 0,
    mapped: false,
    present: true,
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
    type: 'focus_in',
    window: 0x2,
    detail: FOCUS.FIRST,
    previous: null,
  })
  assert.equal(model.focused(), 0x2)
  assert.deepEqual(model.focus_next(0x2, 1), {
    type: 'focus_in',
    window: 0x3,
    detail: FOCUS.FIRST,
    previous: 0x2,
  })
  assert.deepEqual(model.focus_next(0x3, 1), {
    type: 'focus_in',
    window: 0x1,
    detail: FOCUS.FIRST,
    previous: 0x3,
  })
  assert.deepEqual(model.focus_next(0x1, -1), {
    type: 'focus_in',
    window: 0x3,
    detail: FOCUS.LAST,
    previous: 0x1,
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
    type: 'modality',
    window: 0x2,
    on: true,
  })
  assert.equal(model.is_modal(0x2), true)
  apply_event(model, xembed_event(modality_off({ timestamp: 8 })), XEMBED_ATOMS)
  assert.equal(model.is_modal(0x2), false)
  assert.deepEqual(apply_event(model, xembed_event(grab_key({ timestamp: 9, keycode: 38 })), XEMBED_ATOMS), {
    type: 'grab_key',
    window: 0x2,
    keycode: 38,
  })
  assert.deepEqual(model.grabbed_keys(0x2), [38])
  apply_event(model, xembed_event(ungrab_key({ timestamp: 10, keycode: 38 })), XEMBED_ATOMS)
  assert.deepEqual(model.grabbed_keys(0x2), [])
  assert.deepEqual(
    apply_event(
      model,
      xembed_event(register_accelerator({
        timestamp: 11,
        id: 4,
        keysym: 0x62,
        modifiers: MODIFIER.CONTROL,
      })),
      XEMBED_ATOMS,
    ),
    { type: 'register_accelerator', window: 0x2, id: 4, keysym: 0x62, modifiers: MODIFIER.CONTROL },
  )
  assert.deepEqual(model.accelerator_list(0x2), [
    { id: 4, keysym: 0x62, modifiers: MODIFIER.CONTROL },
  ])
  const unregistered = apply_event(model, xembed_event(unregister_accelerator({ timestamp: 12, id: 4 })), XEMBED_ATOMS)
  assert.equal(unregistered.removed, true)
  assert.deepEqual(model.accelerator_list(0x2), [])
})
