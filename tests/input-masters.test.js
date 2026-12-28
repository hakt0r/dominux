// input-masters — the MasterPair state model, live core compatibility aliases
// and master/device lookup helpers.

import { test, assert } from 'test:runner'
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
  keyboard_mods,
  keyboard_of,
  key,
  master_for_source,
  remove_master,
  master_of_device,
  masters_of,
  motion,
  pointer_of,
  pointer_window,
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
  passive_of,
  keyboard_frozen,
} from 'rt:x11/server/grabs.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev, device_source } from '../src/server/devices.js'
import {
  core_master as engine_core_master,
  master_for_source as engine_master_for_source,
  master_of_device as engine_master_of_device,
  pointer_of as engine_pointer_of,
} from 'rt:x11/server/input/masters.js'

const holder = (id = 2) => ({ id, closed: false, sequence: 7, little: true, out: [] })

const window_record = (state, id, parent) => {
  const record = {
    type: 'window', id, owner: 2, parent, children: [],
    x: 0, y: 0, width: 64, height: 32, borderWidth: 0, depth: 24, class: 1, mapped: true,
    attributes: { eventMasks: new Map(), cursor: 0, dontPropagate: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(parent).children.push(id)
  return record
}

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
  for (const field of ['pointer', 'button', 'key', 'keyboard', 'frozen', 'frozenBy', 'pending',
    'keyboardFrozen', 'keyboardFrozenBy', 'keyboardPending', 'lastPointerTime', 'lastKeyboardTime']) {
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

await test('multiple masters are representable and resolve independently', () => {
  const state = create_state({ width: 100, height: 80, config: { noauth: true } })
  const core = core_master(state)
  const second = add_master(state, { pointerId: 6, keyboardId: 7, name: 'seat B' })
  assert.equal(state.input.masters.size, 2, 'two pairs in the masters map')
  assert.equal(masters_of(state), state.input.masters)
  assert.equal(core_master(state), core, 'core stays pair 2/3')
  assert.equal(master_of_device(state, 6), second, 'the second pointer master resolves')
  assert.equal(master_of_device(state, 7), second, 'the second keyboard master resolves')
  assert.equal(master_of_device(state, 3), core, 'core keyboard still resolves to core')
  assert.notEqual(second.pointer, core.pointer, 'pointer state is per master')
  assert.notEqual(second.keyboard, core.keyboard, 'keyboard state is per master')
  assert.notEqual(second.grabs, core.grabs, 'active grabs are per master')
  assert.equal(second.grabs.keys, state.input.passive.keys, 'passive keys stay global')

  state.input.devices.push(
    { id: 6, name: 'seat B pointer', use: 'master', type: 'pointer', attachment: 0, enabled: true },
    { id: 7, name: 'seat B keyboard', use: 'master', type: 'keyboard', attachment: 0, enabled: true },
    { id: 8, name: 'seat B mouse', use: 'slave', type: 'pointer', attachment: 6, enabled: true },
  )
  assert.equal(master_of_device(state, 8), second, 'a slave attached to 6 resolves to the second pair')
  assert.equal(master_for_source(state, { deviceid: 6, sourceid: 8, master: true }), second)
  assert.equal(resolve_master(state, 7), second, 'resolve_master matches either pair id')

  motion(state, 30, 40, null, null, null, second)
  assert.equal(second.pointer.x, 30, 'optional master plumbing moves the second pointer')
  assert.equal(second.pointer.y, 40)
  assert.equal(core.pointer.x, 50, 'the core pointer is untouched')
  assert.equal(core.pointer.y, 40, 'the core pointer stays centred vertically')

  state.input.pointer.x = 1
  state.input.pointer.y = 2
  state.input.pointer.buttons = 0
  button(state, 1, true, null, second)
  assert.equal(second.pointer.buttons, 1, 'optional master plumbing routes button state to the second pointer')
  assert.equal(state.input.pointer.buttons, 0, 'the core pointer button state is untouched')
  button(state, 1, false, null, second)

  set_focus(state, ROOT_WINDOW, 0, second)
  assert.equal(second.keyboard.focus, ROOT_WINDOW, 'focus can target a specific master keyboard')
  assert.equal(core.keyboard.focus, 1, 'core focus is unchanged')
  set_leds(state, 3, second)
  assert.equal(second.keyboard.leds, 3)
  assert.equal(core.keyboard.leds, 0)

  key(state, 40, true, null, second)
  assert.equal(second.keyboard.keysDown.has(40), true, 'keysDown is per keyboard')
  assert.equal(core.keyboard.keysDown.has(40), false, 'the core keyboard does not see the other master key')
  assert.equal(second.keyboard.keycode, 40)
  key(state, 40, false, null, second)
})

await test('active grabs are split per master while passive grabs stay global', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  const core = core_master(state)
  const second = add_master(state, { pointerId: 6, keyboardId: 7, name: 'seat B' })
  const client = holder()
  const other = holder(3)

  grab_key(state, { client, window: ROOT_WINDOW, code: 40, modifiers: 0 })
  assert.equal(state.input.passive.keys.length, 1)
  assert.equal(second.grabs.keys.length, 1, 'the second master sees the global passive grab')

  const held = grab_keyboard(state, {
    client, window: ROOT_WINDOW, ownerEvents: false, pointerMode: 1, keyboardMode: 1, time: 0,
  }, second)
  assert.equal(held, 0, 'the second master grab succeeds')
  assert.equal(active_keyboard(state, second), second.grabs.keyboard, 'the grab is stored on the second master')
  assert.equal(active_keyboard(state), null, 'the core master has no active grab')
  assert.equal(keyboard_frozen(state, second), false)

  const core_grab = grab_keyboard(state, {
    client: other, window: ROOT_WINDOW, ownerEvents: false, pointerMode: 1, keyboardMode: 1, time: 0,
  })
  assert.equal(core_grab, 0, 'a grab on another master does not collide with the core grab')
  assert.equal(active_keyboard(state), core.grabs.keyboard)
  assert.equal(second.grabs.keyboard.client, client, 'the second master keeps its own grab')

  const pointer_held = grab_pointer(state, {
    client, window: ROOT_WINDOW, ownerEvents: false, eventMask: 0,
    pointerMode: 1, keyboardMode: 1, confineTo: 0, cursor: 0, time: 0,
  }, second)
  assert.equal(pointer_held, 0)
  assert.equal(active_pointer(state, second), second.grabs.pointer)
  assert.equal(active_pointer(state), null, 'pointer grabs are isolated per master')

  allow_events(state, client, 1, null, second)
  assert.equal(second.grabs.keyboard.client, client, 'allow_events targets the requested master')
  assert.equal(core.grabs.keyboard.client, other, 'the core grab is unchanged')
})

await test('module facades stay wired to the split input modules', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  const window = window_record(state, 0x400001, ROOT_WINDOW)
  state.input.pointer.x = 5
  state.input.pointer.y = 6
  assert.equal(pointer_window(state), window, 'pointer_window is re-exported')
  assert.equal(keyboard_mods(state).effective, 0, 'keyboard_mods is re-exported')
  warp(state, 10, 12)
  assert.equal(state.input.pointer.x, 10, 'warp still moves the core pointer')
  assert.equal(state.input.pointer.y, 12)
  assert.equal(typeof pointer_of(state).x, 'number')
  assert.equal(create_master_pair({ pointerId: 8, keyboardId: 9 }, state.screen, state.input.passive).pointerId, 8)
})

await test('remove_master clears per-master focus, grabs, repeat, cursor and barrier state', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  const core = core_master(state)
  const second = add_master(state, { pointerId: 6, keyboardId: 7, name: 'seat B' })
  const client = holder()
  grab_keyboard(state, {
    client, window: ROOT_WINDOW, ownerEvents: false, pointerMode: 0, keyboardMode: 0, time: 0,
  }, second)
  set_focus(state, ROOT_WINDOW, 0, second)
  key(state, 40, true, null, second)
  second.keyboard.focus = ROOT_WINDOW
  second.cursor.resourceId = 0x210002
  second.cursor.image = { name: 'text', width: 24, height: 24 }
  second.barrierReleases.set(9, { eventid: 1, released: false })
  assert.ok(second.keyboard.repeatTimers.size > 0, 'a repeat timer was scheduled')

  const removed = remove_master(state, second)
  assert.equal(removed, second)
  assert.equal(state.input.masters.has(6), false, 'the master pair left the map')
  assert.equal(core_master(state), core, 'the core pair survives')
  assert.equal(remove_master(state, core), null, 'the core master cannot be removed')
  assert.equal(second.grabs.keyboard, null, 'active keyboard grab cleared')
  assert.equal(second.grabs.pointer, null, 'active pointer grab cleared')
  assert.equal(second.grabs.keyboardFrozen, false, 'freeze state cleared')
  assert.equal(second.grabs.keyboardPending.length, 0, 'pending keys discarded')
  assert.equal(second.keyboard.repeatTimers.size, 0, 'repeat timers cleared')
  assert.equal(second.keyboard.keysDown.size, 0, 'key-down set cleared')
  assert.equal(second.keyboard.focus, 0, 'focus reset to None')
  assert.equal(second.keyboard.xkb, null, 'XKB session dropped')
  assert.equal(second.cursor.resourceId, undefined, 'cursor selection cleared')
  assert.equal(second.barrierReleases.size, 0, 'barrier tokens cleared')
})

await test('device_source and event_master resolve live attachments and drop floating slaves', () => {
  const state = create_state({ width: 64, height: 32, config: { noauth: true } })
  const second = add_master(state, { pointerId: 6, keyboardId: 7, name: 'seat B' })
  state.input.devices.push(
    { id: 6, name: 'seat B pointer', use: 'master', type: 'pointer', paired: 7, attachment: 0, enabled: true },
    { id: 7, name: 'seat B keyboard', use: 'master', type: 'keyboard', paired: 6, attachment: 0, enabled: true },
  )
  const evdev = create_device({
    name: 'mouse-a', path: '/dev/input/event9',
    caps: { pointer: true, left: true, relative: true, buttonCount: 5 },
  })
  const slave = attach_evdev(state, evdev)
  assert.equal(slave.attachment, 2, 'a new slave attaches to the core pointer by default')
  assert.deepEqual(device_source(evdev, state), { deviceid: 2, sourceid: slave.id, master: true })
  assert.equal(event_master(state, device_source(evdev, state)), core_master(state))

  slave.attachment = 6
  assert.deepEqual(device_source(evdev, state), { deviceid: 6, sourceid: slave.id, master: true })
  assert.equal(event_master(state, device_source(evdev, state)), second, 'reattachment resolves the live master')

  slave.attachment = 0
  const floating = device_source(evdev, state)
  assert.equal(floating.floating, true, 'a floating slave has no routing')
  assert.equal(event_master(state, floating), null, 'a floating source resolves to no master')
  const x = state.input.pointer.x
  motion(state, 25, 26, null, null, floating)
  assert.equal(state.input.pointer.x, x, 'a floating slave moves nothing')
  assert.equal(second.pointer.x, 32, 'the second master stays untouched')
})
