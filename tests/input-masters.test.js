// input-masters — the MasterPair state model, live core compatibility aliases
// and master/device lookup helpers.
import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import {
  add_master,
  allow_events,
  bind_state_aliases,
  button,
  core_master,
  create_input,
  create_master_pair,
  device_by_id,
  event_master,
  key,
  keyboard_mods,
  keyboard_of,
  master_for_source,
  master_of_device,
  masters_of,
  motion,
  pointer_of,
  pointer_window,
  remove_master,
  resolve_master,
  set_focus,
  set_leds,
  warp,
} from '../src/server/input.js'
import {
  active_keyboard,
  active_pointer,
  create_grabs,
  grab_key,
  grab_keyboard,
  grab_pointer,
  keyboard_frozen,
  passive_of,
} from 'rt:x11/server/grabs.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev, device_source } from '../src/server/devices.js'
import {
  core_master as engine_core_master,
  master_for_source as engine_master_for_source,
  master_of_device as engine_master_of_device,
  pointer_of as engine_pointer_of,
} from 'rt:x11/server/input/masters.js'
import { holder, window_record } from './input-masters-helpers.js'
await test('create_state carries a core MasterPair with the full model shape', () => {
  const state = create_state({ width: 320, height: 200, config: { noauth: true } })
  const input = state.input
  assert.equal(input.core.pointer, 2, 'core pointer is 2')
  assert.equal(input.core.keyboard, 3, 'core keyboard is 3')
  assert.ok(input.masters instanceof Map, 'masters is a Map')
  assert.equal(input.masters.size, 1, 'only the core pair exists at bootstrap')
  const master = core_master(state)
  assert.equal(master.pointerId, 2)
  assert.equal(master.keyboardId, 3)
  assert.equal(master.enabled, true, 'the core pair is enabled')
  assert.equal(master.pointer.x, 160, 'core pointer starts centred')
  assert.equal(master.pointer.y, 100)
  assert.equal(master.pointer.confineTo, 0, 'pointer has a confineTo field')
  assert.ok(master.keyboard.keysDown instanceof Set, 'keyboard keeps a key-down set')
  assert.ok(master.keyboard.repeatTimers instanceof Map, 'keyboard keeps repeat timers')
  assert.ok(master.keyboard.modifiers !== undefined, 'keyboard carries modifiers state')
  assert.ok(master.keyboard.xkb !== undefined, 'keyboard carries an xkb slot')
  for (
    const field of [
      'pointer',
      'button',
      'key',
      'keyboard',
      'frozen',
      'frozenBy',
      'pending',
      'keyboardFrozen',
      'keyboardFrozenBy',
      'keyboardPending',
      'lastPointerTime',
      'lastKeyboardTime',
    ]
  ) {
    assert.ok(Object.prototype.hasOwnProperty.call(master.grabs, field), `grabs has ${field}`)
  }
  for (const field of ['resourceId', 'image', 'pixels', 'mask', 'hotspot', 'visible', 'serial', 'lastBox']) {
    assert.ok(Object.prototype.hasOwnProperty.call(master.cursor, field), `cursor has ${field}`)
  }
  assert.ok(master.barrierReleases instanceof Map, 'barrierReleases is a Map')
  assert.equal(typeof master.mru, 'number', 'mru is a number')
  assert.ok(input.passive.keys instanceof Array, 'passive keys are global')
  assert.ok(input.passive.buttons instanceof Array, 'passive buttons are global')
  assert.ok(input.cursorImages instanceof Map, 'cursor image cache is present')
  assert.equal(input.nextDeviceId, 6)
  assert.equal(input.devices.length, 4)
  assert.equal(device_by_id(state, 4).attachment, 2)
})
await test('create_input builds a fresh core pair without a state record', () => {
  const input = create_input({ width: 100, height: 80 })
  assert.equal(input.masters.size, 1)
  assert.equal(input.masters.get(2).pointer.x, 50)
  assert.equal(input.pointer, input.masters.get(2).pointer, 'pointer alias points at the core master')
  assert.equal(input.keyboard, input.masters.get(2).keyboard, 'keyboard alias points at the core master')
  assert.equal(input.grabs, input.masters.get(2).grabs, 'grabs alias points at the core master')
})
await test('input.pointer and input.keyboard stay live views and tolerate replacement', () => {
  const state = create_state({ width: 320, height: 200, config: { noauth: true } })
  const master = core_master(state)
  state.input.pointer.x = 33
  state.input.pointer.y = 44
  state.input.pointer.buttons = 1 << 2
  assert.equal(master.pointer.x, 33, 'field writes reach the core master pointer')
  assert.equal(master.pointer.y, 44)
  assert.equal(master.pointer.buttons, 1 << 2)

  master.pointer.child = 0x123
  assert.equal(state.input.pointer.child, 0x123, 'master writes reach the input alias')

  const replacement = { x: 12, y: 13, buttons: 0 }
  state.input.pointer = replacement
  assert.equal(master.pointer, replacement, 'replacing the alias replaces the core pointer')
  assert.equal(state.input.pointer, replacement, 'the alias reads the replacement back')
  assert.equal(pointer_of(state).x, 12, 'pointer_of sees the replacement')

  state.input.keyboard.focus = 0x200
  assert.equal(master.keyboard.focus, 0x200, 'keyboard alias is live')
  const keyboard = { focus: 0x300, revertTo: 0, keysDown: new Set(), repeatTimers: new Map() }
  state.input.keyboard = keyboard
  assert.equal(master.keyboard, keyboard, 'replacing the keyboard alias replaces the core keyboard')
  assert.equal(state.input.keysDown, keyboard.keysDown, 'keysDown follows the replaced keyboard')
  assert.equal(state.input.repeatTimers, keyboard.repeatTimers, 'repeatTimers follows the replaced keyboard')
  const keys = new Set([38])
  state.input.keysDown = keys
  assert.equal(master.keyboard.keysDown, keys, 'assigning keysDown updates the core keyboard')
})
await test('input.grabs aliases the core active grabs and passive arrays', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  const master = core_master(state)
  assert.equal(state.input.grabs, master.grabs, 'grabs alias is the core master grabs')
  assert.equal(state.input.grabs.keys, state.input.passive.keys, 'passive keys stay reachable through grabs')
  assert.equal(state.input.grabs.buttons, state.input.passive.buttons, 'passive buttons stay reachable through grabs')
  assert.equal(passive_of(state), state.input.passive, 'passive_of resolves the global passive table')

  const client = holder()
  assert.equal(grab_key(state, { client, window: ROOT_WINDOW, code: 40, modifiers: 0 }), true)
  assert.equal(state.input.passive.keys.length, 1, 'passive grab lands in state.input.passive')
  assert.equal(state.input.grabs.keys.length, 1, 'legacy state.input.grabs.keys sees it')
  state.input.passive.keys = []
  assert.equal(state.input.grabs.keys.length, 0, 'replacing passive keys moves the legacy alias')

  const replacement = create_grabs()
  state.input.grabs = replacement
  assert.equal(master.grabs, replacement, 'replacing state.input.grabs updates the core master')
})
await test('state.cursor* and state.xiCursor are live core cursor aliases', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  state.cursor = { name: 'default', width: 16, height: 16, hotspotX: 2, hotspotY: 3 }
  state.cursorPixels = new Uint8Array([1, 2, 3, 4])
  state.cursorVisible = true
  state.pointerCursor = 0x210001
  state.xiCursor = { window: ROOT_WINDOW, cursor: 0x210001, deviceid: 2 }
  bind_state_aliases(state)
  const master = core_master(state)
  assert.equal(master.cursor.image, state.cursor, 'cursor metadata moved onto the core cursor')
  assert.equal(master.cursor.pixels, state.cursorPixels, 'cursor pixels moved onto the core cursor')
  assert.equal(master.cursor.visible, true, 'visibility moved onto the core cursor')
  assert.equal(master.cursor.resourceId, 0x210001, 'pointerCursor maps to resourceId')
  assert.equal(master.cursor.xi.cursor, 0x210001, 'xiCursor maps to the core cursor request')

  const image = { name: 'crosshair', width: 8, height: 8, hotspotX: 1, hotspotY: 1 }
  state.cursor = image
  state.pointerCursor = 0x210002
  state.cursorPixels = new Uint8Array([5, 6])
  assert.equal(master.cursor.image, image, 'assigning state.cursor updates the core master cursor')
  assert.equal(master.cursor.resourceId, 0x210002, 'assigning pointerCursor updates resourceId')
  assert.deepEqual([...master.cursor.pixels], [5, 6])

  master.cursor.visible = false
  master.cursor.hotspot = { x: 4, y: 5 }
  assert.equal(state.cursorVisible, false, 'master cursor visibility shows through state.cursorVisible')
  assert.deepEqual(state.cursorHot, { x: 4, y: 5 }, 'master hotspot shows through state.cursorHot')
})
await test('master and device lookups resolve the core pair and slave attachments', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  const core = core_master(state)
  assert.equal(engine_core_master(state), core, 'engine helper and facade agree on core_master')
  assert.equal(pointer_of(state), core.pointer, 'pointer_of defaults to the core pointer')
  assert.equal(keyboard_of(state), core.keyboard, 'keyboard_of defaults to the core keyboard')
  assert.equal(pointer_of(state, 2), core.pointer, 'pointer_of resolves a master id')
  assert.equal(keyboard_of(state, 3), core.keyboard, 'keyboard_of resolves a master keyboard id')
  assert.equal(master_of_device(state, 2), core, 'the core pointer device resolves to the core pair')
  assert.equal(master_of_device(state, 3), core, 'the core keyboard device resolves to the core pair')
  assert.equal(master_of_device(state, 4), core, 'slave pointer 4 is attached to core 2')
  assert.equal(master_of_device(state, 5), core, 'slave keyboard 5 is attached to core 3')
  assert.equal(master_of_device(state, 99), null, 'unknown ids do not resolve')
  assert.equal(engine_master_of_device(state, 4), core, 'engine helper agrees')
  assert.equal(engine_pointer_of(state, core), core.pointer, 'engine pointer_of agrees')

  state.input.devices.push({ id: 9, use: 'slave', type: 'pointer', attachment: 0, enabled: true })
  assert.equal(master_of_device(state, 9), null, 'a floating slave has no master')
  assert.equal(master_for_source(state, { deviceid: 2, sourceid: 4, master: true }), core)
  assert.equal(master_for_source(state, 4), core, 'a slave id maps to its attached master')
  assert.equal(engine_master_for_source(state, { deviceid: 3, sourceid: 5, master: true }), core)
  assert.equal(master_for_source(state, 1234), core, 'unknown sources fall back to core')
})
