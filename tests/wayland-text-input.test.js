// wayland-text-input — text-input-v3/input-method-v2 state machine routing.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'
import { create_text_input_bridge } from '../src/wayland/text_input.js'

const event = (type, fields = {}) => ({
  type,
  a: 0,
  b: 0,
  c: 0,
  d: 0,
  width: 0,
  height: 0,
  stride: 0,
  format: 0,
  fd: -1,
  text: '',
  ...fields,
})

const recorder = () => {
  const calls = []
  return {
    calls,
    call: (name, ...args) => {
      calls.push([name, ...args])
      return 0
    },
  }
}

const setup = () => {
  const state = create_state({ width: 800, height: 600 })
  const host = recorder()
  const bridge = create_text_input_bridge(state, host)
  return { state, host, bridge }
}

const enable_input = (bridge, id = 1) => {
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_ENTER, { a: id, b: 7 }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_STATE, { a: id, b: 1, c: 0x200, d: 0 }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_SURROUND, { a: id, b: 5, c: 5, d: 1, text: 'hello' }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_CURSOR, { a: id, b: 10, c: 20, width: 30, height: 40 }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_COMMIT, { a: id, b: 1 }))
}

await test('enabling a text input activates the method with content, surrounding text and cursor state', () => {
  const { host, bridge } = setup()
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 1, c: 9 }))
  host.calls.length = 0
  enable_input(bridge)
  assert.deepEqual(host.calls, [
    ['input_method_activate', 2],
    ['input_method_surrounding_text', 2, 'hello', 5, 5],
    ['input_method_text_change_cause', 2, 1],
    ['input_method_content_type', 2, 0x200, 0],
    ['input_method_done', 2],
  ])
  assert.equal(bridge.active_input(), 1)
  assert.equal(bridge.active_method(), 2)
  const input = bridge.inputs.get(1)
  assert.deepEqual(input.cursorRect, { x: 10, y: 20, width: 30, height: 40 })
  assert.equal(input.surrounding, 'hello')
})

await test('IME preedit, delete and commit reach the enabled text input as one done batch', () => {
  const { host, bridge } = setup()
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 1, c: 9 }))
  enable_input(bridge)
  host.calls.length = 0
  bridge.handle(event(EVENT_TYPES.IME_PREEDIT, { a: 2, b: 1, c: 2, text: 'ni' }))
  bridge.handle(event(EVENT_TYPES.IME_DELETE, { a: 2, b: 1, c: 0 }))
  bridge.handle(event(EVENT_TYPES.IME_COMMIT, { a: 2, text: '你' }))
  assert.deepEqual(host.calls, [], 'edits wait for the input method applied boundary')
  bridge.handle(event(EVENT_TYPES.IME_COMMIT_APPLIED, { a: 2, b: 1 }))
  assert.deepEqual(host.calls, [
    ['text_input_delete_surrounding', 1, 1, 0],
    ['text_input_commit_string', 1, '你'],
    ['text_input_preedit', 1, 'ni', 1, 2],
    ['text_input_done', 1],
  ])
})

await test('disabling or leaving the text input deactivates the method once', () => {
  const { host, bridge } = setup()
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 1, c: 9 }))
  enable_input(bridge)
  host.calls.length = 0
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_STATE, { a: 1, b: 0 }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_COMMIT, { a: 1, b: 2 }))
  assert.deepEqual(host.calls, [
    ['input_method_deactivate', 2],
    ['input_method_done', 2],
  ])
  assert.equal(bridge.active_input(), null)
  host.calls.length = 0
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_LEAVE, { a: 1, b: 7 }))
  assert.deepEqual(host.calls, [], 'leave after disable does not deactivate again')
})

await test('a text input enabled before a method appears activates when the method arrives', () => {
  const { host, bridge } = setup()
  enable_input(bridge)
  assert.equal(host.calls.length, 0)
  assert.equal(bridge.active_input(), 1)
  host.calls.length = 0
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 4, b: 1, c: 3 }))
  assert.deepEqual(host.calls, [
    ['input_method_activate', 4],
    ['input_method_surrounding_text', 4, 'hello', 5, 5],
    ['input_method_text_change_cause', 4, 1],
    ['input_method_content_type', 4, 0x200, 0],
    ['input_method_done', 4],
  ])
})

await test('edits from an inactive or unknown method are ignored', () => {
  const { host, bridge } = setup()
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 1, c: 9 }))
  enable_input(bridge)
  host.calls.length = 0
  bridge.handle(event(EVENT_TYPES.IME_COMMIT, { a: 99, text: 'no' }))
  bridge.handle(event(EVENT_TYPES.IME_COMMIT_APPLIED, { a: 99 }))
  assert.deepEqual(host.calls, [])
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_LEAVE, { a: 1, b: 7 }))
  host.calls.length = 0
  bridge.handle(event(EVENT_TYPES.IME_COMMIT, { a: 2, text: 'late' }))
  bridge.handle(event(EVENT_TYPES.IME_COMMIT_APPLIED, { a: 2 }))
  assert.deepEqual(host.calls, [], 'no text input focus means no delivery')
})

await test('popup surfaces and cursor rectangles are tracked and surfaced to callbacks', () => {
  const state = create_state({ width: 800, height: 600 })
  const host = recorder()
  const rects = []
  const bridge = create_text_input_bridge(state, host, {
    on_popup_rect: (_state, popup, rect) => rects.push([popup.id, rect]),
  })
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 1, c: 9 }))
  bridge.handle(event(EVENT_TYPES.INPUT_POPUP, { a: 4, b: 7, c: 2 }))
  assert.deepEqual(bridge.popups.get(4), { id: 4, surface: 7, method: 2, rect: null })
  bridge.handle(event(EVENT_TYPES.INPUT_POPUP_RECT, { a: 4, b: 10, c: 20, width: 30, height: 40 }))
  assert.deepEqual(rects, [[4, { x: 10, y: 20, width: 30, height: 40 }]])
})

await test('an input popup surface maps override-redirect and follows the cursor rectangle', async () => {
  const state = create_state({ width: 800, height: 600 })
  state.scale = { milli: 1000 }
  const commands = {
    configure: async () => 0,
    frame_done: async () => 0,
    release_buffer: async () => 0,
    close_surface: async () => 0,
  }
  const mapper = create_surface_mapper(state, commands)
  const host = recorder()
  const bridge = create_text_input_bridge(state, host)
  state.waylandSurfaces = mapper.surfaces
  state.waylandTextInput = bridge
  await mapper.handle(event(EVENT_TYPES.SURFACE_NEW, { a: 1 }))
  await mapper.handle(event(EVENT_TYPES.TOPLEVEL, { a: 1, text: 'editor' }))
  await mapper.handle(event(EVENT_TYPES.SURFACE_NEW, { a: 2 }))
  const parent = mapper.surfaces.get(1)
  parent.window.x = 100
  parent.window.y = 50
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_ENTER, { a: 1, b: 1 }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_STATE, { a: 1, b: 1 }))
  bridge.handle(event(EVENT_TYPES.TEXT_INPUT_COMMIT, { a: 1, b: 1 }))
  bridge.handle(event(EVENT_TYPES.INPUT_POPUP, { a: 4, b: 2, c: 9 }))
  await mapper.handle(event(EVENT_TYPES.INPUT_POPUP, { a: 4, b: 2, c: 9 }))
  const popup = mapper.surfaces.get(2)
  assert.equal(popup.kind, 'input_popup')
  assert.equal(popup.window.attributes.overrideRedirect, true)
  assert.equal(popup.window.mapped, true)
  bridge.handle(event(EVENT_TYPES.INPUT_POPUP_RECT, { a: 4, b: 10, c: 20, width: 5, height: 6 }))
  await mapper.handle(event(EVENT_TYPES.INPUT_POPUP_RECT, { a: 4, b: 10, c: 20, width: 5, height: 6 }))
  assert.deepEqual([popup.window.x, popup.window.y], [110, 76])
})

await test('input panels, virtual keyboards and method loss are tracked', () => {
  const state = create_state({ width: 800, height: 600 })
  const host = recorder()
  const keys = []
  const bridge = create_text_input_bridge(state, host, {
    on_virtual_key: (_state, vk, key) => keys.push([vk, key]),
  })
  bridge.handle(event(EVENT_TYPES.INPUT_PANEL, { a: 3, b: 8, c: 2, d: 0 }))
  assert.deepEqual(bridge.panels.get(3), { id: 3, surface: 8, kind: 2, output: 0 })
  bridge.handle(event(EVENT_TYPES.VIRTUAL_KEYBOARD, { a: 5, b: 1 }))
  assert.equal(bridge.virtualKeyboards.has(5), true)
  bridge.handle(event(EVENT_TYPES.VK_KEY, { a: 5, b: 100, c: 30, d: 1 }))
  assert.deepEqual(keys, [[5, { time: 100, key: 30, state: 1 }]])
  bridge.handle(event(EVENT_TYPES.VIRTUAL_KEYBOARD, { a: 5, b: 0 }))
  assert.equal(bridge.virtualKeyboards.has(5), false)
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 1, c: 9 }))
  enable_input(bridge)
  bridge.handle(event(EVENT_TYPES.INPUT_METHOD, { a: 2, b: 0, c: 9 }))
  assert.equal(bridge.methods.has(2), false)
  assert.equal(bridge.active_method(), null)
  assert.equal(bridge.active_input(), 1, 'the text input stays enabled for a future method')
})
