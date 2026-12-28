// migrate/masters — snapshot/restore of the MasterPair state model, including
// per-master focus/cursor/active grabs and backwards-compatible v1 input.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../../src/server/state.js'
import { create_client } from '../../src/server/connection.js'
import { add_master, core_master } from '../../src/server/input.js'
import { grab_key, grab_keyboard, grab_pointer, passive_of } from 'rt:x11/server/grabs.js'
import { snapshot_state } from '../../src/server/migrate/snapshot.js'
import { decode_snapshot, encode_snapshot } from '../../src/server/migrate/wire.js'
import { restore_state } from '../../src/server/migrate/restore.js'

const headless = (options) => {
  const state = create_state(options)
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const restored_state = (snapshot) =>
  restore_state(snapshot, {
    create_state: (options) => headless(options),
  })

const live_state = () => {
  const state = headless({ width: 64, height: 32, config: { noauth: true } })
  const client = create_client(state, 0, 'holder')
  client.setupDone = true
  const core = core_master(state)
  const second = add_master(state, { pointerId: 6, keyboardId: 7, name: 'seat B' })
  state.input.devices.push(
    {
      id: 6,
      name: 'seat B pointer',
      use: 'master',
      type: 'pointer',
      attachment: 0,
      enabled: true,
      buttons: 5,
      axes: 2,
    },
    { id: 7, name: 'seat B keyboard', use: 'master', type: 'keyboard', attachment: 0, enabled: true },
  )
  state.input.nextDeviceId = 8
  state.input.pointer.x = 11
  state.input.pointer.y = 12
  state.input.pointer.buttons = 1 << 2
  state.input.keyboard.focus = ROOT_WINDOW
  state.input.keyboard.revertTo = 1
  state.input.keyboard.group = 2
  state.input.keyboard.lockedMods = 0x02
  state.input.keyboard.repeatDelay = 500
  state.input.keysDown.add(38)

  state.cursor = { name: 'default', width: 16, height: 16, hotspotX: 2, hotspotY: 3 }
  state.cursorPixels = new Uint8Array([1, 2, 3, 4])
  state.cursorVisible = true
  state.pointerCursor = 0x210001
  state.xiCursor = { window: ROOT_WINDOW, cursor: 0x210001, deviceid: 2 }

  second.pointer.x = 30
  second.pointer.y = 31
  second.pointer.buttons = 1
  second.keyboard.focus = ROOT_WINDOW
  second.keyboard.group = 1
  second.keyboard.leds = 3
  second.keyboard.keysDown.add(40)
  second.cursor.resourceId = 0x210002
  second.cursor.image = { name: 'crosshair', width: 8, height: 8 }
  second.cursor.visible = true
  second.mru = 5

  grab_key(state, { client, window: ROOT_WINDOW, code: 40, modifiers: 0 })
  grab_keyboard(state, {
    client,
    window: ROOT_WINDOW,
    ownerEvents: false,
    pointerMode: 1,
    keyboardMode: 0,
    time: 0,
  }, second)
  grab_pointer(state, {
    client,
    window: ROOT_WINDOW,
    ownerEvents: false,
    eventMask: 0,
    pointerMode: 0,
    keyboardMode: 1,
    confineTo: 0,
    cursor: 0,
    time: 0,
  }, core)
  return { state, client, core, second }
}

await test('snapshot → wire → restore preserves multiple masters, passive grabs and cursors', async () => {
  const live = live_state()
  const snapshot = await snapshot_state(live.state, { capture: false })
  assert.equal(snapshot.version, 1, 'the envelope version stays wire-compatible')
  assert.equal(snapshot.input.version, 2, 'the input shape is versioned')
  assert.ok(Array.isArray(snapshot.input.masters), 'masters are captured as an array')
  assert.equal(snapshot.input.masters.length, 2, 'both masters are captured')
  assert.equal(snapshot.input.passive.keys.length, 1, 'passive grabs move to input.passive')

  const bytes = encode_snapshot(snapshot)
  assert.ok(bytes instanceof Uint8Array, 'the snapshot encodes')
  const decoded = decode_snapshot(bytes)
  assert.equal(decoded.ok, true, decoded.error?.message)
  const restored = restored_state(decoded.snapshot)
  assert.equal(restored.ok, true, restored.error?.message)
  const state = restored.state

  assert.equal(state.input.masters.size, 2, 'both master pairs return')
  assert.deepEqual(state.input.core, { pointer: 2, keyboard: 3 }, 'core ids stay fixed')
  const core = core_master(state)
  assert.equal(core.pointerId, 2)
  assert.equal(core.keyboardId, 3)
  assert.equal(state.input.pointer.x, 11, 'the core pointer position survives')
  assert.equal(state.input.pointer.y, 12)
  assert.equal(state.input.pointer.buttons, 1 << 2, 'the core button state survives')
  assert.equal(state.input.keyboard.focus, ROOT_WINDOW, 'the core focus survives')
  assert.equal(state.input.keyboard.revertTo, 1)
  assert.equal(state.input.keyboard.group, 2, 'the XKB group survives')
  assert.equal(state.input.keyboard.lockedMods, 0x02, 'the XKB locked modifiers survive')
  assert.equal(state.input.keyboard.repeatDelay, 500, 'repeat settings survive')
  assert.equal(state.input.keysDown.has(38), true, 'keysDown survives on the core keyboard')
  assert.equal(state.input.grabs.pointer, core.grabs.pointer, 'the core active pointer grab is restored')
  assert.equal(core.grabs.pointer.client.id, live.client.id, 'the grab owner is rebound to the restored client')
  assert.equal(core.grabs.frozen, true, 'the Sync pointer grab keeps its freeze state')

  assert.equal(state.input.passive.keys.length, 1, 'the passive key grab survives')
  assert.equal(state.input.grabs.keys.length, 1, 'the legacy grabs.keys alias sees the passive grab')
  assert.equal(state.input.passive.keys[0].client.id, live.client.id, 'the passive grab owner is rebound')
  assert.equal(state.input.passive.buttons.length, 0)

  assert.equal(state.cursor.width, 16, 'state.cursor aliases the restored core cursor')
  assert.equal(core.cursor.image.name, 'default')
  assert.equal(core.cursor.resourceId, 0x210001, 'pointerCursor survives on the core cursor')
  assert.equal(state.pointerCursor, 0x210001, 'the root pointerCursor alias reads the core cursor')
  assert.deepEqual([...state.cursorPixels], [1, 2, 3, 4], 'cursor pixels survive')
  assert.equal(state.cursorVisible, true)
  assert.equal(state.xiCursor.cursor, 0x210001, 'xiCursor survives')

  const second = state.input.masters.get(6)
  assert.equal(second.pointerId, 6)
  assert.equal(second.keyboardId, 7)
  assert.equal(second.name, 'seat B', 'the master name survives')
  assert.equal(second.pointer.x, 30, 'the second pointer position survives')
  assert.equal(second.pointer.y, 31)
  assert.equal(second.pointer.buttons, 1)
  assert.equal(second.keyboard.focus, ROOT_WINDOW, 'per-master focus survives')
  assert.equal(second.keyboard.group, 1)
  assert.equal(second.keyboard.leds, 3)
  assert.equal(second.keyboard.keysDown.has(40), true)
  assert.equal(second.cursor.resourceId, 0x210002, 'per-master cursor selection survives')
  assert.equal(second.cursor.image.name, 'crosshair')
  assert.equal(second.mru, 5, 'the MRU marker survives')
  assert.equal(second.grabs.keyboard.client.id, live.client.id, 'the per-master keyboard grab survives')
  assert.equal(second.grabs.keyboardFrozen, true, 'the keyboard freeze survives on its master')
  assert.equal(state.input.nextDeviceId, 8, 'the monotonic device id counter survives')
  assert.equal(state.input.grabs.keys, passive_of(state).keys, 'passive aliases are re-linked')
})

await test('a legacy v1 snapshot with only pointer/keyboard/grabs restores into the core pair', async () => {
  const base_state = headless({ width: 64, height: 32, config: { noauth: true } })
  const holder = create_client(base_state, 0, 'holder')
  holder.setupDone = true
  const base = await snapshot_state(base_state, { capture: false })
  const legacy_input = {
    pointer: { x: 7, y: 8, buttons: 1, child: 0, window: null, path: null, syncing: false },
    keyboard: {
      focus: ROOT_WINDOW,
      revertTo: 1,
      keycode: 40,
      shift: true,
      lock: false,
      control: true,
      mod1: false,
      mod2: false,
      mod3: false,
      mod4: false,
      mod5: false,
      latchedMods: 0,
      lockedMods: 0x02,
      group: 1,
      lockedGroup: 0,
      repeatDelay: 500,
      repeatInterval: 30,
      repeatRate: 33,
      repeatEnabled: true,
      leds: 1,
    },
    keysDown: [38, 39],
    devices: [
      {
        id: 2,
        name: 'Virtual core pointer',
        use: 'master',
        type: 'pointer',
        attachment: 0,
        enabled: true,
        buttons: 5,
        axes: 2,
      },
      { id: 3, name: 'Virtual core keyboard', use: 'master', type: 'keyboard', attachment: 0, enabled: true },
    ],
    grabs: {
      keys: [],
      buttons: [{
        client: holder.id,
        window: ROOT_WINDOW,
        code: 1,
        modifiers: 0x8000,
        eventMask: 0,
        pointerMode: 1,
        keyboardMode: 1,
        ownerEvents: false,
        confineTo: 0,
        cursor: 0,
      }],
      key: null,
      button: null,
      keyboard: {
        client: holder.id,
        window: ROOT_WINDOW,
        ownerEvents: false,
        pointerMode: 1,
        keyboardMode: 0,
        time: 0,
        confineTo: 0,
      },
      pointer: null,
      frozen: false,
      frozenBy: 0,
      lastKeyboardTime: 50,
      lastPointerTime: 60,
      pendingCount: 0,
    },
  }
  const legacy = { ...base, version: 1, input: legacy_input }
  const restored = restored_state(legacy)
  assert.equal(restored.ok, true, restored.error?.message)
  const state = restored.state

  assert.equal(state.input.masters.size, 1, 'a single core pair is created')
  const core = core_master(state)
  assert.equal(core.pointerId, 2)
  assert.equal(core.keyboardId, 3)
  assert.equal(state.input.pointer.x, 7, 'legacy pointer x restores')
  assert.equal(state.input.pointer.y, 8)
  assert.equal(state.input.pointer.buttons, 1)
  assert.equal(state.input.keyboard.focus, ROOT_WINDOW, 'legacy focus restores')
  assert.equal(state.input.keyboard.shift, true, 'legacy modifier booleans restore')
  assert.equal(state.input.keyboard.modifiers.shift, true, 'the modifier view stays in sync')
  assert.equal(state.input.keyboard.control, true)
  assert.equal(state.input.keyboard.group, 1)
  assert.equal(state.input.keyboard.repeatDelay, 500)
  assert.equal(state.input.keyboard.leds, 1)
  assert.equal(state.input.keysDown.has(38), true, 'legacy keysDown restores')
  assert.equal(state.input.keysDown.has(39), true)
  assert.equal(state.input.keyboard.keysDown.has(38), true, 'keysDown aliases the core keyboard')
  assert.equal(state.input.passive.buttons.length, 1, 'legacy passive button grabs move to passive storage')
  assert.equal(state.input.grabs.buttons.length, 1, 'the legacy grabs.buttons alias still works')
  assert.equal(state.input.grabs.keyboard.client.id, holder.id, 'the legacy active keyboard grab restores')
  assert.equal(state.input.grabs.lastKeyboardTime, 50, 'legacy grab timing restores')
  assert.equal(state.input.nextDeviceId, 6, 'the next device id is not lowered')
  assert.equal(state.input.devices.length, 2)
})

await test('restore accepts a v2 envelope with the masters input shape', async () => {
  const live = live_state()
  const snapshot = await snapshot_state(live.state, { capture: false })
  const restored = restored_state({ ...snapshot, version: 2 })
  assert.equal(restored.ok, true, restored.error?.message)
  const state = restored.state
  assert.equal(state.input.masters.size, 2)
  assert.equal(core_master(state).pointer.x, 11)
})
