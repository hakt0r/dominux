// input-mapping — SetPointerMapping remaps or disables buttons before routing,
// and the core state mask still only carries the first five buttons.

import { assert, test } from 'test:runner'
import { CORE, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { button, state_mask } from '../src/server/input.js'
import { open_client, request, send } from './wire.js'

const BUTTON_MASK = EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease

const setup = () => {
  const { state, client } = open_client()
  const window = create_window(state, client, state.resources.get(state.screen.root), client.base | 0x200, {
    x: 10,
    y: 20,
    width: 200,
    height: 150,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  window.mapped = true
  set_event_mask(window, client, BUTTON_MASK)
  state.input.pointer.x = 50
  state.input.pointer.y = 50
  client.out.length = 0
  return { state, client }
}

const set_map = (state, client, map) => send(state, client, request(CORE.SetPointerMapping, map.length, [...map, 0]))

const last_button = (client) => {
  const bytes = client.out.at(-1)
  return { type: bytes[0], button: bytes[1] }
}

await test('a left-handed pointer map remaps button events and state mask bits', () => {
  const { state, client } = setup()
  set_map(state, client, [3, 2, 1])
  assert.deepEqual(state.pointerMap, [3, 2, 1], 'SetPointerMapping stores the map')
  client.out.length = 0

  button(state, 1, true)
  assert.deepEqual(last_button(client), { type: 4, button: 3 }, 'physical button 1 becomes logical button 3')
  assert.equal(state.input.pointer.buttons, 1 << 3, 'the logical button is recorded as its X button bit')
  assert.equal(state_mask(state), 1 << (8 + 2), 'Button3Mask is reported')

  button(state, 1, false)
  assert.deepEqual(last_button(client), { type: 5, button: 3 }, 'the release uses the same mapping')
  assert.equal(state.input.pointer.buttons, 0, 'the logical button clears')
  assert.equal(state_mask(state), 0, 'the state mask clears')

  button(state, 3, true)
  assert.deepEqual(last_button(client), { type: 4, button: 1 }, 'physical button 3 becomes logical button 1')
  assert.equal(state_mask(state), 1 << 8, 'Button1Mask is reported')
})

await test('a zero mapping entry disables that physical button', () => {
  const { state, client } = setup()
  set_map(state, client, [0, 2, 3])
  client.out.length = 0

  button(state, 1, true)
  button(state, 1, false)
  assert.equal(client.out.length, 0, 'a disabled button emits nothing')
  assert.equal(state.input.pointer.buttons, 0, 'a disabled button leaves no state')
  assert.equal(state_mask(state), 0, 'a disabled button does not touch the state mask')

  button(state, 2, true)
  assert.deepEqual(last_button(client), { type: 4, button: 2 }, 'other buttons still pass through')
})

await test('buttons above five route but never enter the core state mask', () => {
  const { state, client } = setup()

  button(state, 8, true)
  assert.deepEqual(last_button(client), { type: 4, button: 8 }, 'button 8 is routed to the client')
  assert.equal(state.input.pointer.buttons, 1 << 8, 'XI2 keeps the high button bit')
  assert.equal(state_mask(state), 0, 'the core mask only has buttons 1-5')
  button(state, 8, false)

  button(state, 5, true)
  assert.equal(state_mask(state), 1 << (8 + 4), 'Button5Mask is the last core state bit')
})
