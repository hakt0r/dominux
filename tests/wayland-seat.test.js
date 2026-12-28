// wayland-seat — keycode translation, modifier mapping, surface hit testing,
// focus gating, scroll routing and cleanup against a recording host.

import { assert, test } from 'test:runner'
import { create_seat, surface_at, surface_for_window } from '../src/wayland/seat.js'
import { create_state } from '../src/server/state.js'
import { button, key, repeat_key, scroll } from '../src/server/input.js'
import { focused, recorder, surface } from './wayland-seat-helpers.js'

await test('an X keycode reaches the host as evdev (keycode - 8)', () => {
  const { host, seat } = focused()
  seat.key(38, true)
  assert.deepEqual(host.calls, [['keyboard_key', 1, 1000, 30, 1]])
})

await test('key release sets the released state and a low keycode is ignored', () => {
  const { host, seat } = focused()
  seat.key(38, false)
  seat.key(7, true)
  assert.deepEqual(host.calls, [['keyboard_key', 1, 1000, 30, 0]])
})

await test('the server modifier state maps straight onto wl_keyboard modifiers', () => {
  const { host, seat } = focused()
  seat.modifiers(0x01, 0x02, 0x04, 0x00)
  assert.deepEqual(host.calls, [['keyboard_modifiers', 1, 1, 2, 4, 0]])
})

await test('keyboard focus enters, stays put, moves and unfocuses', () => {
  const host = recorder()
  const seat = create_seat(host)
  seat.focus(7)
  seat.focus(7)
  seat.focus(8)
  seat.unfocus()
  assert.deepEqual(host.calls, [
    ['keyboard_enter', 1, 7],
    ['keyboard_leave', 1, 7],
    ['keyboard_enter', 1, 8],
    ['keyboard_leave', 1, 8],
  ])
  assert.equal(seat.keyboard_surface(), null)
})

await test('no focused Wayland surface suppresses every input send', () => {
  const host = recorder()
  const seat = create_seat(host)
  seat.key(38, true)
  seat.modifiers(1, 0, 0, 0)
  seat.motion(10, 20)
  seat.button(1, true)
  seat.button(4, true)
  seat.axis(15)
  seat.pointer_leave(7)
  assert.deepEqual(host.calls, [], 'nothing is broadcast without a focused surface')
  assert.equal(seat.keyboard_surface(), null)
  assert.equal(seat.pointer_surface(), null)
})

await test('synthetic X key repeat never reaches the Wayland host', () => {
  const { host, seat } = focused()
  seat.key(39, false, true)
  seat.key(39, true, true)
  assert.deepEqual(host.calls, [])
  const state = create_state({ width: 800, height: 600 })
  state.waylandSeat = seat
  key(state, 39, true)
  assert.deepEqual(host.calls, [['keyboard_key', 1, 1000, 31, 1]])
  host.calls.length = 0
  repeat_key(state, 39, 2000)
  assert.deepEqual(host.calls, [], 'autorepeat stays an X client concern')
})

await test('repeat_info sends rate and delay when the host has the command and exposes the hook otherwise', () => {
  const supported = recorder({ supported: ['keyboard_repeat_info'] })
  const seat = create_seat(supported)
  seat.repeat_info(600, 40)
  assert.deepEqual(supported.calls, [['keyboard_repeat_info', 1, 25, 600]])
  assert.deepEqual(seat.repeat_state(), { delay: 600, interval: 40 })
  seat.repeat_info(300, 50)
  assert.deepEqual(supported.calls[1], ['keyboard_repeat_info', 1, 20, 300])

  const plain = recorder()
  const hooked = create_seat(plain)
  assert.deepEqual(hooked.repeat_info(300, 50), { delay: 300, interval: 50 })
  assert.deepEqual(plain.calls, [])
  assert.deepEqual(hooked.repeat_state(), { delay: 300, interval: 50 })
})

await test('pointer events are grouped into frames when the host supports wl_pointer v5 frame', () => {
  const supported = recorder({ supported: ['pointer_frame'] })
  const seat = create_seat(supported)
  seat.pointer_at({ wayland: { surfaces: new Map([[1, surface(1, 0, 0, 100, 100)]]) } }, 10, 10)
  supported.calls.length = 0
  seat.motion(12, 14)
  seat.button(1, true)
  seat.axis(120, 0)
  seat.pointer_leave(1)
  assert.deepEqual(supported.calls, [
    ['pointer_motion', 1, 1000, 12, 14],
    ['pointer_frame', 1],
    ['pointer_button', 1, 1000, 272, 1],
    ['pointer_frame', 1],
    ['pointer_axis', 1, 1000, 0, 120],
    ['pointer_frame', 1],
    ['pointer_leave', 1, 1],
    ['pointer_frame', 1],
  ])
})

await test('axis source, discrete detents and value120 join the axis frame with one source', () => {
  const supported = recorder({
    supported: ['pointer_frame', 'pointer_axis_source', 'pointer_axis_discrete', 'pointer_axis_value120'],
  })
  const seat = create_seat(supported)
  seat.pointer_enter(7, 0, 0)
  supported.calls.length = 0
  seat.axis(120, 0)
  assert.deepEqual(supported.calls, [
    ['pointer_axis_source', 1, 0],
    ['pointer_axis_discrete', 1, 0, 1],
    ['pointer_axis_value120', 1, 0, 120],
    ['pointer_axis', 1, 1000, 0, 120],
    ['pointer_frame', 1],
  ])
  supported.calls.length = 0
  seat.scroll(360, 240)
  assert.deepEqual(supported.calls, [
    ['pointer_axis_source', 1, 0],
    ['pointer_axis_discrete', 1, 0, 2],
    ['pointer_axis_value120', 1, 0, 240],
    ['pointer_axis', 1, 1000, 0, 240],
    ['pointer_axis_discrete', 1, 1, 3],
    ['pointer_axis_value120', 1, 1, 360],
    ['pointer_axis', 1, 1000, 1, 360],
    ['pointer_frame', 1],
  ])
  supported.calls.length = 0
  seat.axis_source(1)
  seat.axis_discrete(0, -2)
  seat.axis_value120(0, -240)
  seat.frame()
  assert.deepEqual(supported.calls, [
    ['pointer_axis_source', 1, 1],
    ['pointer_axis_discrete', 1, 0, -2],
    ['pointer_axis_value120', 1, 0, -240],
    ['pointer_frame', 1],
  ])
})

await test('non-wheel values skip discrete detents but still send value120', () => {
  const supported = recorder({ supported: ['pointer_axis_value120'] })
  const seat = create_seat(supported)
  seat.pointer_enter(7, 0, 0)
  supported.calls.length = 0
  seat.axis(15, 0)
  assert.deepEqual(supported.calls, [
    ['pointer_axis_value120', 1, 0, 15],
    ['pointer_axis', 1, 1000, 0, 15],
  ])
})

await test('a surface is found only inside its mapped rectangle', () => {
  const state = { wayland: { surfaces: new Map([[1, surface(1, 10, 20, 100, 50)]]) } }
  assert.equal(surface_at(state, 10, 20).id, 1)
  assert.equal(surface_at(state, 109, 69).id, 1)
  assert.equal(surface_at(state, 9, 20), null)
  assert.equal(surface_at(state, 110, 20), null)
  assert.equal(surface_at(state, 10, 70), null)
  assert.equal(surface_at({}, 10, 20), null)
})

await test('an unmapped surface is skipped and higher z wins', () => {
  const lower = surface(1, 0, 0, 100, 100, { z: 0 })
  const hidden = surface(2, 0, 0, 100, 100, { mapped: false, z: 5 })
  const higher = surface(3, 50, 50, 100, 100, { z: 1 })
  const state = { wayland: { surfaces: new Map([[1, lower], [2, hidden], [3, higher]]) } }
  assert.equal(surface_at(state, 10, 10).id, 1)
  assert.equal(surface_at(state, 60, 60).id, 3)
})

await test('an X focus window resolves to its Wayland surface', () => {
  const state = { wayland: { surfaces: new Map([[4, surface(4, 0, 0, 10, 10)]]) } }
  assert.equal(surface_for_window(state, { id: 0x304 }).id, 4)
  assert.equal(surface_for_window(state, 0x304).id, 4)
  assert.equal(surface_for_window(state, 0x999), null)
  assert.equal(surface_for_window({}, { id: 1 }), null)
})
