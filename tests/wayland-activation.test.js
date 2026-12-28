// wayland-activation — xdg_activation_v1 token validation and focus/raise mapping.

import { assert, test } from 'test:runner'
import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { root_window } from 'rt:x11/server/windows.js'
import { create_state } from '../src/server/state.js'
import { activation_token, create_activation_bridge } from '../src/wayland/activation.js'
import { EVENT_TYPES } from '../src/wayland/events.js'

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

const make_window = (state, id) => {
  const root = root_window(state)
  const window = {
    type: 'window',
    id,
    parent: root.id,
    children: [],
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    borderWidth: 0,
    mapped: true,
    owner: 1,
    properties: new Map(),
    attributes: { overrideRedirect: false, eventMasks: new Map() },
  }
  state.resources.set(id, window)
  root.children.push(id)
  return window
}

const setup = (options = {}) => {
  const state = create_state({ width: 800, height: 600 })
  const first = make_window(state, 500)
  make_window(state, 501)
  state.waylandSurfaces = new Map([[7, { id: 7, window: 500 }], [8, { id: 8, window: 501 }]])
  const bridge = create_activation_bridge(state, { call: async () => 0 }, options)
  return { state, bridge, first }
}

const token_event = (a, appId = 'org.test') =>
  event(EVENT_TYPES.ACTIVATION_TOKEN, { a, b: 42, c: 7, d: 1, text: appId })

await test('a committed token activates its target surface once and raises/focuses the X window', () => {
  const { state, bridge } = setup()
  bridge.handle(token_event(1))
  assert.equal(bridge.tokens.has('dominux-activate-1'), true)
  assert.equal(activation_token(1), 'dominux-activate-1')
  const result = bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'dominux-activate-1' }))
  assert.equal(result, 1)
  assert.equal(state.input.keyboard.focus, 500)
  assert.deepEqual(root_window(state).children, [501, 500], 'the window is raised above its sibling')
  assert.equal(bridge.tokens.has('dominux-activate-1'), false, 'tokens are one-shot')
  state.input.keyboard.focus = 501
  bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'dominux-activate-1' }))
  assert.equal(state.input.keyboard.focus, 501, 'a reused token is ignored')
})

await test('unknown and expired tokens do not change focus or stacking', () => {
  let now = 1000
  const { state, bridge } = setup({ now: () => now, ttl: 5000 })
  state.input.keyboard.focus = 501
  bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'dominux-activate-9' }))
  assert.equal(state.input.keyboard.focus, 501)
  bridge.handle(token_event(2))
  now += 6000
  bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'dominux-activate-2' }))
  assert.equal(state.input.keyboard.focus, 501)
  assert.equal(bridge.tokens.has('dominux-activate-2'), false)
})

await test('XDG_ACTIVATION_TOKEN from the environment is honored once without a token object', () => {
  const { state, bridge } = setup({ env_token: () => 'launch-token' })
  const result = bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'launch-token' }))
  assert.equal(result, 1)
  assert.equal(state.input.keyboard.focus, 500)
  state.input.keyboard.focus = 501
  bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'launch-token' }))
  assert.equal(state.input.keyboard.focus, 501, 'the environment token is consumed once too')
})

await test('a window manager receives _NET_ACTIVE_WINDOW instead of direct focus stealing', () => {
  const { state, bridge, first } = setup()
  const root = root_window(state)
  root.attributes.eventMasks.set(99, EVENT_MASK.SubstructureRedirect)
  const wm = { id: 99, out: [], sequence: 0, little: true, closed: false }
  state.clients.push(wm)
  bridge.handle(token_event(3))
  const result = bridge.handle(event(EVENT_TYPES.ACTIVATE, { a: 7, b: 1, text: 'dominux-activate-3' }))
  assert.equal(result, 1)
  assert.equal(wm.out.length, 1, 'the WM got a ClientMessage')
  assert.notEqual(state.input.keyboard.focus, first.id, 'the server did not steal focus itself')
})
