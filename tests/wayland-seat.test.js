// wayland-seat — keycode translation, modifier mapping, surface hit testing,
// focus gating, scroll routing and cleanup against a recording host.

import { test, assert } from 'test:runner'
import { build_keymap } from '../src/wayland/keymap.js'
import { create_seat, forget_surface_focus, surface_at, surface_for_window } from '../src/wayland/seat.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'
import { create_state } from '../src/server/state.js'
import { button, key, repeat_key, scroll } from '../src/server/input.js'

const recorder = ({ supported = [] } = {}) => {
  const calls = []
  const has = new Set(supported)
  return {
    calls,
    now: () => 1000,
    has: (name) => has.has(name),
    call(name, ...args) {
      calls.push([name, ...args])
      return 0
    },
  }
}

const surface = (id, x, y, width, height, extra = {}) =>
  ({ id, window: 0x300 + id, x, y, width, height, mapped: true, ...extra })

const focused = (options) => {
  const host = recorder(options)
  const seat = create_seat(host)
  seat.focus(7)
  host.calls.length = 0
  return { host, seat }
}

const pointer_focused = () => {
  const host = recorder()
  const seat = create_seat(host)
  seat.pointer_enter(7, 0, 0)
  host.calls.length = 0
  return { host, seat }
}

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

await test('the X window under the pointer picks its surface before rectangle order', () => {
  const host = recorder()
  const seat = create_seat(host)
  const bottom = surface(1, 0, 0, 100, 100)
  const top = surface(2, 0, 0, 100, 100)
  const state = { wayland: { surfaces: new Map([[1, bottom], [2, top]]) } }
  seat.pointer_at(state, 10, 10, { id: bottom.window })
  assert.deepEqual(host.calls, [
    ['pointer_enter', 1, 1, 10, 10],
    ['pointer_motion', 1, 1000, 10, 10],
  ])
  host.calls.length = 0
  seat.pointer_at(state, 10, 10, { id: top.window })
  assert.deepEqual(host.calls, [
    ['pointer_leave', 1, 1],
    ['pointer_enter', 1, 2, 10, 10],
    ['pointer_motion', 1, 1000, 10, 10],
  ])
  host.calls.length = 0
  seat.pointer_at(state, 10, 10, { id: 0x999 })
  assert.deepEqual(host.calls, [['pointer_leave', 1, 2]], 'an X window leaves Wayland focus')
})

await test('pointer enter uses surface-local coordinates and leaves on exit', () => {
  const host = recorder()
  const seat = create_seat(host)
  const state = { wayland: { surfaces: new Map([[1, surface(1, 10, 20, 100, 50)]]) } }
  seat.pointer_at(state, 40, 30)
  seat.pointer_at(state, 41, 31)
  seat.pointer_at(state, 500, 500)
  assert.deepEqual(host.calls, [
    ['pointer_enter', 1, 1, 30, 10],
    ['pointer_motion', 1, 1000, 30, 10],
    ['pointer_motion', 1, 1000, 31, 11],
    ['pointer_leave', 1, 1],
  ])
})

await test('crossing to another surface leaves the old one first', () => {
  const host = recorder()
  const seat = create_seat(host)
  const state = { wayland: { surfaces: new Map([[1, surface(1, 10, 20, 100, 50)], [2, surface(2, 0, 0, 10, 10)]]) } }
  seat.pointer_at(state, 40, 30)
  seat.pointer_at(state, 5, 5)
  assert.deepEqual(host.calls, [
    ['pointer_enter', 1, 1, 30, 10],
    ['pointer_motion', 1, 1000, 30, 10],
    ['pointer_leave', 1, 1],
    ['pointer_enter', 1, 2, 5, 5],
    ['pointer_motion', 1, 1000, 5, 5],
  ])
})

await test('without a focused surface pointer motion stays silent', () => {
  const host = recorder()
  const seat = create_seat(host)
  seat.pointer_at({}, 400, 300)
  assert.deepEqual(host.calls, [])
})

await test('motion, axis and buttons are gated on pointer focus', () => {
  const { host, seat } = pointer_focused()
  seat.motion(12, 34)
  seat.axis(15, 0)
  seat.button(1, true)
  seat.button(1, false)
  seat.pointer_leave(9)
  seat.pointer_leave(7)
  assert.deepEqual(host.calls, [
    ['pointer_motion', 1, 1000, 12, 34],
    ['pointer_axis', 1, 1000, 0, 15],
    ['pointer_button', 1, 1000, 272, 1],
    ['pointer_button', 1, 1000, 272, 0],
    ['pointer_leave', 1, 7],
  ])
  host.calls.length = 0
  seat.motion(1, 2)
  seat.axis(5, 0)
  seat.button(1, true)
  assert.deepEqual(host.calls, [], 'focus is gone after leaving')
})

await test('X buttons map to Linux button codes and the wheel becomes axis', () => {
  const { host, seat } = pointer_focused()
  seat.button(1, true)
  seat.button(3, false)
  seat.button(2, true)
  seat.button(4, true)
  seat.button(5, false)
  seat.button(6, true)
  seat.axis(15)
  assert.deepEqual(host.calls, [
    ['pointer_button', 1, 1000, 272, 1],
    ['pointer_button', 1, 1000, 273, 0],
    ['pointer_button', 1, 1000, 274, 1],
    ['pointer_axis', 1, 1000, 0, -120],
    ['pointer_axis', 1, 1000, 1, -120],
    ['pointer_axis', 1, 1000, 0, 15],
  ])
})

await test('real scroll events route to wl_pointer.axis and evdev wheel buttons do not double it', () => {
  const state = create_state({ width: 800, height: 600 })
  const host = recorder()
  const seat = create_seat(host)
  state.waylandSeat = seat
  seat.pointer_enter(7, 0, 0)
  host.calls.length = 0
  scroll(state, 120, 360, { deviceid: 2, sourceid: 4, master: true })
  assert.deepEqual(host.calls, [
    ['pointer_axis', 1, 1000, 0, 360],
    ['pointer_axis', 1, 1000, 1, 120],
  ])
  host.calls.length = 0
  button(state, 4, true, { deviceid: 2, sourceid: 4, master: true })
  assert.deepEqual(host.calls, [], 'the evdev wheel detent is carried by scroll()')
  button(state, 4, true)
  assert.deepEqual(host.calls, [['pointer_axis', 1, 1000, 0, -120]], 'a synthetic X wheel button still maps')
})

await test('destroying a Wayland surface releases both keyboard and pointer focus', async () => {
  const state = create_state({ width: 800, height: 600 })
  const host = recorder()
  const seat = create_seat(host)
  state.waylandSeat = seat
  const commands = {
    frame_done: async () => 0, release_buffer: async () => 0, close_surface: async () => 0,
    buffer_copy: async () => 0, buffer_fd: async () => -1, popup_done: async () => 0,
    decoration: async () => 0, surface_scale: async () => 0, configure: async () => 0,
  }
  const mapper = create_surface_mapper(state, commands)
  await mapper.handle({ type: EVENT_TYPES.SURFACE_NEW, a: 7 })
  seat.focus(7)
  seat.pointer_enter(7, 0, 0)
  host.calls.length = 0
  await mapper.handle({ type: EVENT_TYPES.SURFACE_DEL, a: 7 })
  assert.deepEqual(host.calls, [
    ['keyboard_leave', 1, 7],
    ['pointer_leave', 1, 7],
  ])
  assert.equal(seat.keyboard_surface(), null)
  assert.equal(seat.pointer_surface(), null)
  assert.equal(forget_surface_focus(state, 7), null, 'cleanup is idempotent')
})

await test('an outside click or Escape dismisses a grabbed popup once', () => {
  const host = recorder()
  const seat = create_seat(host)
  const surfaces = new Map([
    [10, { id: 10, kind: 'popup', grab: { seat: 1 }, parent: 2, x: 0, y: 0, width: 100, height: 100, mapped: true }],
    [20, { id: 20, kind: 'toplevel', parent: null, x: 200, y: 0, width: 100, height: 100, mapped: true }],
  ])
  const state = { waylandSurfaces: surfaces }
  seat.pointer_at(state, 250, 50)
  host.calls.length = 0
  seat.button(1, true)
  const done = host.calls.filter(([name]) => name === 'popup_done')
  assert.deepEqual(done, [['popup_done', 10]])
  assert.equal(surfaces.get(10).grab, null)
  surfaces.get(10).grab = { seat: 1 }
  seat.pointer_at(state, 50, 50)
  host.calls.length = 0
  seat.button(1, true)
  assert.deepEqual(host.calls.filter(([name]) => name === 'popup_done'), [], 'a click inside keeps the grab')
  host.calls.length = 0
  seat.key(9, true)
  assert.deepEqual(host.calls.filter(([name]) => name === 'popup_done'), [['popup_done', 10]])
})

await test('the generated keymap carries the server key table and modifier map', () => {
  const text = build_keymap({})
  assert.ok(text.startsWith('xkb_keymap {'))
  assert.ok(text.includes('key <K038> { type[Group1] = "ALPHABETIC", [ 0x61, 0x41 ] };'))
  assert.ok(text.includes('key <K010> { type[Group1] = "TWO_LEVEL", [ 0x31, 0x21 ] };'))
  assert.ok(text.includes('key <K020> { type[Group1] = "FOUR_LEVEL", [ 0x2d, 0x5f, 0x2212, 0x2014 ] };'))
  assert.ok(text.includes('modifier_map Shift { <K050>, <K062> };'))
  assert.ok(text.includes('modifier_map Mod4 { <I133>, <I134> };'))
  assert.ok(text.endsWith('\n'))
})
