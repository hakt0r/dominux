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
  assert.equal(second.pointer.buttons, 1 << 1, 'optional master plumbing routes button state to the second pointer')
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
    client,
    window: ROOT_WINDOW,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 1,
    time: 0,
  }, second)
  assert.equal(held, 0, 'the second master grab succeeds')
  assert.equal(active_keyboard(state, second), second.grabs.keyboard, 'the grab is stored on the second master')
  assert.equal(active_keyboard(state), null, 'the core master has no active grab')
  assert.equal(keyboard_frozen(state, second), false)

  const core_grab = grab_keyboard(state, {
    client: other,
    window: ROOT_WINDOW,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 1,
    time: 0,
  })
  assert.equal(core_grab, 0, 'a grab on another master does not collide with the core grab')
  assert.equal(active_keyboard(state), core.grabs.keyboard)
  assert.equal(second.grabs.keyboard.client, client, 'the second master keeps its own grab')

  const pointer_held = grab_pointer(state, {
    client,
    window: ROOT_WINDOW,
    ownerEvents: false,
    eventMask: 0,
    pointerMode: 1,
    keyboardMode: 1,
    confineTo: 0,
    cursor: 0,
    time: 0,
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
    client,
    window: ROOT_WINDOW,
    ownerEvents: false,
    pointerMode: 0,
    keyboardMode: 0,
    time: 0,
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
    name: 'mouse-a',
    path: '/dev/input/event9',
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
