// wayland-cursor — wp_cursor_shape_v1 mapping, cursor-role precedence and
// hotspot edge cases.

import { assert, test } from 'test:runner'
import { BUILTIN_SHAPES } from '../src/backend/cursor-art.js'
import { set_cursor } from '../src/backend/cursor.js'
import { create_state } from '../src/server/state.js'
import {
  apply_cursor_shape,
  apply_wayland_cursor,
  clamp_cursor_hotspot,
  create_cursor_bridge,
  cursor_shape_name,
  CURSOR_SHAPES,
  forget_cursor_surface,
  sync_wayland_cursor,
} from '../src/wayland/cursor.js'
import { EVENT_TYPES } from '../src/wayland/events.js'

const event = (fields) => ({
  type: 0,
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

await test('every cursor-shape enum maps to a bundled cursor and unknown shapes fall back to default', () => {
  assert.equal(Object.keys(CURSOR_SHAPES).length, 34)
  for (let shape = 1; shape <= 34; shape++) {
    const name = cursor_shape_name(shape)
    assert.ok(name !== null, `shape ${shape} maps`)
    assert.ok(BUILTIN_SHAPES[name] !== undefined, `bundled cursor ${name}`)
  }
  assert.equal(cursor_shape_name(0), null)
  assert.equal(cursor_shape_name(35), null)
  assert.equal(cursor_shape_name('text'), null)
  assert.equal(cursor_shape_name(9), 'text')
  assert.equal(cursor_shape_name(5), 'wait')
  assert.equal(cursor_shape_name(14), 'not-allowed')
  assert.equal(cursor_shape_name(17), 'grab')
  assert.equal(cursor_shape_name(34), 'zoom-out')
})

await test('CURSOR_SHAPE applies the named cursor and records the shape state', () => {
  const state = create_state({ width: 200, height: 200 })
  state.waylandSeat = { pointer_surface: () => null }
  const bridge = create_cursor_bridge(state)
  const result = bridge.handle(event({ type: EVENT_TYPES.CURSOR_SHAPE, a: 1, b: 44, c: 9 }))
  assert.equal(result.name, 'text')
  assert.deepEqual(state.waylandCursorShape, { shape: 9, name: 'text' })
  assert.equal(state.cursor.name, 'text')
  assert.equal(typeof state.cursor.hotspotX, 'number', 'the builtin cursor hotspot is applied')
  bridge.handle(event({ type: EVENT_TYPES.CURSOR_SHAPE, a: 1, b: 45, c: 999 }))
  assert.deepEqual(state.waylandCursorShape, { shape: 0, name: 'default' })
  assert.equal(state.cursor.name, 'default')
  assert.equal(bridge.handle(event({ type: EVENT_TYPES.TITLE, a: 1 })), null)
})

await test('a custom cursor surface wins while focused and the shape returns after leave', () => {
  const state = create_state({ width: 200, height: 200 })
  set_cursor(state, 'default')
  state.waylandSeat = { pointer_surface: () => 7 }
  state.waylandCursor = { surface: 7, width: 32, height: 32, hotspot: { x: 1, y: 2 } }
  apply_cursor_shape(state, 12)
  assert.equal(state.waylandCursorShape.name, 'copy')
  assert.equal(state.cursor.name, 'default', 'the custom surface cursor is not replaced while focused')
  state.waylandSeat = { pointer_surface: () => 8 }
  sync_wayland_cursor(state)
  assert.equal(state.cursor.name, 'copy', 'leaving the custom surface restores the shape')
  state.waylandSeat = { pointer_surface: () => null }
  state.waylandCursor = { surface: 7, width: 32, height: 32, hotspot: { x: 1, y: 2 } }
  forget_cursor_surface(state, 7)
  assert.equal(state.waylandCursor, null)
  assert.equal(state.cursor.name, 'default')
  sync_wayland_cursor(state)
  assert.equal(state.cursor.name, 'copy', 'the stored shape is reapplied rather than lost')
})

await test('cursor hotspots clamp to the cursor bounds and invalid commits are ignored', async () => {
  assert.deepEqual(clamp_cursor_hotspot({ x: -5, y: 999 }, 32, 16), { x: 0, y: 15 })
  assert.deepEqual(clamp_cursor_hotspot({ x: 4.9, y: 7.2 }, 10, 10), { x: 4, y: 7 })
  assert.deepEqual(clamp_cursor_hotspot(undefined, 10, 10), { x: 0, y: 0 })
  const state = create_state({ width: 100, height: 100 })
  state.waylandCursor = { surface: 3, width: 16, height: 16, hotspot: { x: 1, y: 1 } }
  const commands = { buffer_copy: async () => 0 }
  const zero = await apply_wayland_cursor(
    state,
    { id: 3, hotspot: { x: 0, y: 0 } },
    commands,
    event({ b: 5, width: 0, height: 16 }),
  )
  assert.equal(zero, null)
  const negative = await apply_wayland_cursor(
    state,
    { id: 3, hotspot: { x: 0, y: 0 } },
    commands,
    event({ b: 5, width: -4, height: 16 }),
  )
  assert.equal(negative, null)
  assert.deepEqual(state.waylandCursor.hotspot, { x: 1, y: 1 }, 'an invalid commit leaves the existing cursor intact')
})
