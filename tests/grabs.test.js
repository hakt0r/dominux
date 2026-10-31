// grabs — passive key grabs must reach the grabbing client before focus
// delivery, which is how a window manager sees its Mod4 bindings.

import { test, assert } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { grab_key, ungrab_key, ANY_MODIFIER } from '../src/server/grabs.js'
import { key } from '../src/server/input.js'

const MOD4 = 0x40
const KEY_D = 40

const client = () => ({ id: 2, closed: false, sequence: 7, little: true, out: [] })

const window_record = (state, id, parent) => {
  const record = {
    type: 'window', id, owner: 2, parent, children: [],
    x: 0, y: 0, width: 16, height: 8, borderWidth: 0, depth: 24,
    class: 1, mapped: true, attributes: { eventMasks: new Map() },
  }
  state.resources.set(id, record)
  const record_parent = state.resources.get(parent)
  record_parent.children.push(id)
  return record
}

const setup = () => {
  const state = create_state({ width: 16, height: 8 })
  const holder = client()
  const focus = window_record(state, 0x200001, state.screen.root)
  state.input.keyboard.focus = focus.id
  window_record(state, 0x200002, state.screen.root)
  grab_key(state, { client: holder, window: state.screen.root, code: KEY_D, modifiers: MOD4 })
  state.input.keyboard.mod4 = true
  return { state, holder, focus }
}

const event_of = (bytes) => ({ type: bytes[0], keycode: bytes[1] })

await test('a grabbed mod-key reaches the grab client instead of the focus', () => {
  const { state, holder } = setup()
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 1, 'the grabbing client saw the press')
  assert.deepEqual(event_of(holder.out[0]), { type: 2, keycode: KEY_D }, 'KeyPress for the bound key')
  key(state, KEY_D, false)
  assert.equal(holder.out.length, 2, 'the grabbing client saw the release')
  assert.deepEqual(event_of(holder.out[1]), { type: 3, keycode: KEY_D }, 'KeyRelease closes the grab')
  assert.equal(state.input.grabs.key, null, 'no grab stays active')
})

await test('an ungrabbed key does not reach any client', () => {
  const { state, holder } = setup()
  ungrab_key(state, { client: holder, window: state.screen.root, code: KEY_D, modifiers: ANY_MODIFIER })
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 0, 'nothing was grabbed')
})

await test('Caps Lock and Num Lock do not break a grab', () => {
  const { state, holder } = setup()
  state.input.keyboard.lockedMods = 0x02 | 0x10
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 1, 'the grab still matches with Lock and Mod2 set')
})

await test('a grab on an unrelated window does not activate', () => {
  const state = create_state({ width: 16, height: 8 })
  const holder = client()
  const focus = window_record(state, 0x200001, state.screen.root)
  state.input.keyboard.focus = focus.id
  const unrelated = window_record(state, 0x200003, state.screen.root)
  grab_key(state, { client: holder, window: unrelated.id, code: KEY_D, modifiers: MOD4 })
  state.input.keyboard.mod4 = true
  key(state, KEY_D, true)
  assert.equal(holder.out.length, 0, 'the grab window is not an ancestor of the focus')
})
