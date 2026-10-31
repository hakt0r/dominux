// wayland-seat — keycode translation, modifier mapping, surface hit testing and
// focus transitions against a recording host.

import { test, assert } from 'test:runner'
import { build_keymap } from '../src/wayland/keymap.js'
import { create_seat, surface_at, surface_for_window } from '../src/wayland/seat.js'

const recorder = () => {
  const calls = []
  return {
    calls,
    now: () => 1000,
    call(name, ...args) {
      calls.push([name, ...args])
      return 0
    },
  }
}

const surface = (id, x, y, width, height, extra = {}) =>
  ({ id, window: 0x300 + id, x, y, width, height, mapped: true, ...extra })

await test('an X keycode reaches the host as evdev (keycode - 8)', () => {
  const host = recorder()
  create_seat(host).key(38, true)
  assert.deepEqual(host.calls, [['keyboard_key', 1, 1000, 30, 1]])
})

await test('key release sets the released state and a low keycode is ignored', () => {
  const host = recorder()
  const seat = create_seat(host)
  seat.key(38, false)
  seat.key(7, true)
  assert.deepEqual(host.calls, [['keyboard_key', 1, 1000, 30, 0]])
})

await test('the server modifier state maps straight onto wl_keyboard modifiers', () => {
  const host = recorder()
  create_seat(host).modifiers(0x01, 0x02, 0x04, 0x00)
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

await test('with no surface registry pointer motion still reaches the host', () => {
  const host = recorder()
  create_seat(host).pointer_at({}, 400, 300)
  assert.deepEqual(host.calls, [['pointer_motion', 1, 1000, 400, 300]])
})

await test('X buttons map to Linux button codes and the wheel becomes axis', () => {
  const host = recorder()
  const seat = create_seat(host)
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
