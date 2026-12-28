// wayland-seat — keycode translation, modifier mapping, surface hit testing,
// focus gating, scroll routing and cleanup against a recording host.

import { assert, test } from 'test:runner'
import { build_keymap } from '../src/wayland/keymap.js'
import { create_seat, forget_surface_focus } from '../src/wayland/seat.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { create_surface_mapper } from '../src/wayland/surface.js'
import { create_state } from '../src/server/state.js'
import { button, key, scroll } from '../src/server/input.js'
import { focused, pointer_focused, recorder, surface } from './wayland-seat-helpers.js'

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
    frame_done: async () => 0,
    release_buffer: async () => 0,
    close_surface: async () => 0,
    buffer_copy: async () => 0,
    buffer_fd: async () => -1,
    popup_done: async () => 0,
    decoration: async () => 0,
    surface_scale: async () => 0,
    configure: async () => 0,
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
