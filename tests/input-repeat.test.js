// input-repeat — X11 autorepeat repeats only the last pressed non-modifier
// key as a Release/Press pair through ordinary key routing.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { grab_key } from 'rt:x11/server/grabs.js'
import { key, repeat_key } from '../src/server/input.js'

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const client = (id = 2) => ({ id, closed: false, sequence: 7, little: true, out: [] })

const window_record = (state, id, owner) => {
  const record = {
    type: 'window',
    id,
    owner,
    parent: state.screen.root,
    children: [],
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { eventMasks: new Map([[owner, EVENT_MASK.KeyPress | EVENT_MASK.KeyRelease]]) },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const setup = () => {
  const state = create_state({ width: 800, height: 600 })
  const holder = client()
  state.clients = [holder]
  const window = window_record(state, 0x300001, holder.id)
  state.input.keyboard.focus = window.id
  return { state, holder, window }
}

const press = (bytes) => ({ type: bytes[0], keycode: bytes[1], time: view(bytes).getUint32(4, true) })

await test('autorepeat sends Release then Press for the last pressed key and updates time', () => {
  const { state, holder } = setup()
  key(state, 38, true)
  key(state, 39, true)
  assert.deepEqual([...state.input.repeatTimers.keys()], [39], 'only the last non-modifier key is scheduled')
  key(state, 50, true)
  assert.deepEqual([...state.input.repeatTimers.keys()], [39], 'a modifier key does not steal repeat')
  holder.out.length = 0
  state.time = 0
  const due = state.input.repeatTimers.get(39)

  repeat_key(state, 39, 1234)
  assert.equal(state.time, 1234, 'the repeat advances the server time')
  assert.deepEqual(holder.out.map(press), [
    { type: 3, keycode: 39, time: 1234 },
    { type: 2, keycode: 39, time: 1234 },
  ], 'clients see a Release followed by a Press')
  assert.deepEqual([...state.input.repeatTimers.keys()], [39], 'the repeat does not reschedule')
  assert.equal(state.input.repeatTimers.get(39), due, 'the repeat deadline is unchanged')
  assert.equal(state.input.keysDown.has(39), true, 'the key stays held')
  assert.equal(state.input.keysDown.has(38), true, 'other held keys stay down')

  key(state, 39, false)
  assert.equal(state.input.repeatTimers.has(39), false, 'releasing the repeat key stops the timer')
})

await test('autorepeat reaches the Wayland seat in Release/Press order', () => {
  const { state } = setup()
  const calls = []
  state.waylandSeat = { key: (code, pressed) => calls.push([code, pressed]) }
  key(state, 39, true)
  calls.length = 0
  repeat_key(state, 39, 2000)
  assert.deepEqual(calls, [[39, false], [39, true]], 'the compositor sees the same Release/Press pair')
})

await test('autorepeat through a passive grab stays on the grab owner', () => {
  const { state, holder } = setup()
  const grabber = client(3)
  grab_key(state, { client: grabber, window: state.screen.root, code: 40, modifiers: 0 })
  key(state, 40, true)
  holder.out.length = 0
  grabber.out.length = 0

  repeat_key(state, 40, 3000)
  assert.deepEqual(grabber.out.map(press), [
    { type: 3, keycode: 40, time: 3000 },
    { type: 2, keycode: 40, time: 3000 },
  ], 'the passive grab matches the repeated Release and Press')
  assert.equal(holder.out.length, 0, 'the focus does not see the grabbed repeat')
})

await test('passive grabs match modifier state before the modifier key toggles', () => {
  const { state, holder } = setup()
  const grabber = client(3)
  grab_key(state, { client: grabber, window: state.screen.root, code: 50, modifiers: 0 })

  key(state, 50, true)
  assert.equal(state.input.keyboard.shift, true, 'the modifier still toggles on press')
  assert.equal(grabber.out.length, 1, 'the grab matched the pre-toggle modifier state')
  assert.deepEqual(
    press(grabber.out[0]),
    { type: 2, keycode: 50, time: state.time >>> 0 },
    'the grab owner sees the press',
  )
  assert.equal(holder.out.length, 0, 'the focused window sees no press')
})
