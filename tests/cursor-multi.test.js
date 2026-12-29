// cursor-multi — per-master cursor selection, shared image cache, per-master
// damage boxes and ownership of the single hardware cursor plane.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { add_master, motion, sync_pointer_cursor } from '../src/server/input.js'
import { resync_hardware_cursor, set_cursor, sync_cursor } from '../src/backend/cursor.js'
import { compose, cursor_in_backend } from '../src/backend/compositor.js'
import { take_screen_damage } from '../src/server/damage-frame.js'
import { renderer_of } from '../src/server/render_ops.js'
import { ROOT_WINDOW } from '../src/server/state.js'

const headless = (width = 140, height = 100) => {
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  return state
}

const with_second = () => {
  const state = headless()
  const second = add_master(state, { pointerId: 6, keyboardId: 7, name: 'seat B' })
  state.input.devices.push(
    {
      id: 6,
      name: 'seat B pointer',
      use: 'master',
      type: 'pointer',
      paired: 7,
      attachment: 0,
      enabled: true,
      buttons: 5,
      axes: 2,
    },
    { id: 7, name: 'seat B keyboard', use: 'master', type: 'keyboard', paired: 6, attachment: 0, enabled: true },
  )
  state.input.pointer.x = 20
  state.input.pointer.y = 20
  second.pointer.x = 70
  second.pointer.y = 25
  return { state, second }
}

const pixel_at = async (state, renderer, x, y) => {
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x, y, width: 1, height: 1 })
  return [...pixels]
}

const inked = (pixels) => pixels[0] + pixels[1] + pixels[2] > 0

await test('two masters keep independent cursor images and positions', () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'text', second)
  assert.equal(state.cursor.name, 'default', 'the core cursor is the arrow')
  assert.equal(state.cursor.width, 32)
  assert.equal(second.cursor.image.name, 'text', 'the second cursor is the I-beam')
  assert.equal(second.cursor.image.width, 24)
  assert.notEqual(state.cursor, second.cursor.image, 'cursor metadata is per master')
  assert.notEqual(state.cursorPixels, second.cursor.pixels, 'cursor images are independent')
})

await test('the compositor draws every visible master cursor', async () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'text', second)
  const renderer = renderer_of(state)
  compose(state)
  assert.ok(inked(await pixel_at(state, renderer, 20, 20)), 'the core arrow is painted on the core pointer')
  assert.ok(inked(await pixel_at(state, renderer, 70, 25)), 'the second I-beam is painted on the second pointer')
})

await test('moving one master damages only that cursor old and new boxes', () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'text', second)
  take_screen_damage(state)
  motion(state, 110, 75, null, null, null, second)
  const boxes = take_screen_damage(state)
  const covers = (x, y) =>
    boxes.some((entry) => x >= entry.x && x < entry.x + entry.width && y >= entry.y && y < entry.y + entry.height)
  assert.equal(covers(70 - 11, 25 - 12), true, 'the old second cursor box is damaged')
  assert.equal(covers(110 - 11 + 23, 75 - 12 + 23), true, 'the new second cursor box is damaged')
  assert.equal(covers(20 - 7, 20 - 1), false, 'the untouched core cursor is not damaged')
})

await test('changing a second master cursor damages its old and new sprite boxes', () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'text', second)
  take_screen_damage(state)
  set_cursor(state, 'default', second)
  const boxes = take_screen_damage(state)
  assert.equal(second.cursor.image.name, 'default')
  const covers = (x, y) =>
    boxes.some((entry) => x >= entry.x && x < entry.x + entry.width && y >= entry.y && y < entry.y + entry.height)
  assert.equal(covers(70 - 11, 25 - 12), true, 'the old sprite box is damaged')
  assert.equal(covers(70 - 7 + 31, 25 - 1 + 31), true, 'the new sprite box is damaged')
})

await test('masters share the cursor image cache and renderer image', () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'default', second)
  const entry = state.input.cursorImages.get('shape:default')
  assert.ok(entry !== undefined, 'the builtin cursor is cached by shape')
  assert.equal(
    second.cursor.imageHandle,
    state.input.masters.get(2).cursor.imageHandle,
    'both masters reuse the same uploaded image handle',
  )
  assert.equal(second.cursor.pixels, state.input.masters.get(2).cursor.pixels, 'both share the cached pixels')
  assert.equal(entry.pixels, second.cursor.pixels)
})

await test('only the hardware-plane owner is skipped by the compositor', async () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'text', second)
  state.backend.cursorInHardware = true
  state.backend.cursorOwner = second.pointerId
  assert.equal(cursor_in_backend(state, second), true, 'the MRU owner is owned by the plane')
  assert.equal(cursor_in_backend(state, state.input.masters.get(2)), false, 'the other master is software drawn')
  const renderer = renderer_of(state)
  compose(state)
  assert.ok(inked(await pixel_at(state, renderer, 20, 20)), 'the core cursor still lands in the scanout')
  assert.equal(inked(await pixel_at(state, renderer, 70, 25)), false, 'the plane owner is not burned in')
})

await test('the MRU master is selected for the hardware cursor plane', async () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  set_cursor(state, 'default', second)
  state.backend.cursorInHardware = true
  await sync_cursor(state)
  assert.equal(state.backend.cursorOwner, 2, 'with equal MRU the core pointer owns the plane')
  motion(state, 100, 60, null, null, null, second)
  await sync_cursor(state)
  assert.equal(state.backend.cursorOwner, 6, 'moving the second master hands it the plane')
  motion(state, 15, 15)
  await sync_cursor(state)
  assert.equal(state.backend.cursorOwner, 2, 'moving the core master hands it back')
})

await test('VT reacquire re-arms the hardware cursor at the current pointer', async () => {
  const state = headless()
  const synced = []
  state.backend.modeSet = true
  state.backend.cursorState = { enabled: true, reload: false, failed: false, x: 10, y: 20 }
  state.backend.syncCursor = async (target) => {
    synced.push(target)
  }
  assert.equal(await resync_hardware_cursor(state), true)
  assert.equal(state.backend.cursorState.enabled, false, 'the next sync reloads the plane image')
  assert.equal(state.backend.cursorState.reload, true)
  assert.equal(state.backend.cursorState.x, null, 'the cached position is forgotten')
  assert.equal(state.backend.cursorState.y, null)
  assert.equal(synced.length, 1, 'the cursor is applied immediately after the CRTC returns')
})

await test('pointer movement marks the moved master MRU and per-master cursor selection follows the window', () => {
  const { state, second } = with_second()
  set_cursor(state, 'default')
  motion(state, 33, 44, null, null, null, second)
  assert.ok(second.mru > state.input.masters.get(2).mru, 'the moved master becomes MRU')

  const cursorId = 0x790001
  state.resources.set(cursorId, { type: 'cursor', id: cursorId, owner: 1, kind: 'glyph', sourceChar: 34 })
  const root = state.resources.get(ROOT_WINDOW)
  root.attributes.cursor = cursorId
  sync_pointer_cursor(state, root, second)
  assert.equal(second.cursor.resourceId, cursorId, 'the second master selects the window cursor')
  assert.equal(second.cursor.image.name, 'crosshair')
  assert.notEqual(state.input.masters.get(2).cursor.resourceId, cursorId, 'the core master cursor is unchanged')
})
