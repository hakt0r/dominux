// damage-compose — only damaged rectangles are recomposited, bottom to top.

import { test, assert } from 'test:runner'
import { compose, compose_damage } from '../src/backend/compositor.js'
import { renderer_of, fill } from '../src/server/render_ops.js'
import { take_screen_damage } from '../src/server/damage-frame.js'
import { create_state } from '../src/server/state.js'

const WIDTH = 8
const HEIGHT = 4

const headless_state = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  return state
}

const attach = (state, id, x, y, width, height) => {
  const record = {
    type: 'window', id, width, height, depth: 24, visual: 0x21,
    parent: state.screen.root, mapped: true, class: 1, x, y,
    borderWidth: 0, children: [], attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const paint = (state, record, pixel) => {
  const area = { x: 0, y: 0, width: record.width, height: record.height }
  fill(state, record, area, pixel, 'src')
}

const settle = async (state) => renderer_of(state).flush({ wait: true })

const pixels_of = (state) => state.backend.scanoutImage.pixels

const at = (state, x, y) => {
  const offset = (y * WIDTH + x) * 4
  return [...pixels_of(state).subarray(offset, offset + 4)]
}

const sentinel = (state, x, y) => {
  const offset = (y * WIDTH + x) * 4
  pixels_of(state).set([0x12, 0x34, 0x56, 0x78], offset)
}

await test('a damaged rectangle is recomposited without touching the rest', async () => {
  const state = headless_state()
  const child = attach(state, 0x410001, 0, 0, 2, 2)
  paint(state, child, 0x00ff0000)
  assert.equal(compose(state), true, 'the reference composition runs')
  await settle(state)
  sentinel(state, 7, 3)
  paint(state, child, 0x0000ff00)
  state.pendingDamage.push({ drawable: child.id, x: 0, y: 0, width: 2, height: 2 })
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [{ x: 0, y: 0, width: 2, height: 2 }], 'only the window rect is dirty')
  assert.equal(compose_damage(state, damage), true, 'the damage composition runs')
  await settle(state)
  assert.deepEqual(at(state, 0, 0), [0, 0xff, 0, 0xff], 'the damaged pixels were repainted')
  assert.deepEqual(at(state, 7, 3), [0x12, 0x34, 0x56, 0x78], 'untouched pixels keep their bytes')
})

await test('overlapping windows recompose in stacking order', async () => {
  const state = headless_state()
  const bottom = attach(state, 0x410002, 0, 0, 4, 4)
  const top = attach(state, 0x410003, 1, 1, 2, 2)
  paint(state, bottom, 0x000000ff)
  paint(state, top, 0x00ff0000)
  compose(state)
  state.pendingDamage.push({ drawable: bottom.id, x: 0, y: 0, width: 4, height: 4 })
  state.pendingDamage.push({ drawable: top.id, x: 0, y: 0, width: 2, height: 2 })
  const damage = take_screen_damage(state)
  compose_damage(state, damage)
  await settle(state)
  assert.deepEqual(at(state, 0, 0), [0xff, 0, 0, 0xff], 'the bottom window owns non-overlapping pixels')
  assert.deepEqual(at(state, 2, 2), [0, 0, 0xff, 0xff], 'the top window wins where they overlap')
})

await test('moving a window damages its old and new geometry', async () => {
  const state = headless_state()
  const child = attach(state, 0x410004, 0, 0, 2, 2)
  paint(state, child, 0x00ff0000)
  compose(state)
  take_screen_damage(state)
  child.x = 4
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [
    { x: 0, y: 0, width: 2, height: 2 },
    { x: 4, y: 0, width: 2, height: 2 },
  ], 'both the vacated and the new rect are dirty')
  compose_damage(state, damage)
  await settle(state)
  assert.deepEqual(at(state, 0, 0), [0xff, 0xff, 0xff, 0xff], 'the old position falls back to the wallpaper')
  assert.deepEqual(at(state, 4, 0), [0, 0, 0xff, 0xff], 'the new position shows the window')
})

await test('unmapping a window reveals what was underneath', async () => {
  const state = headless_state()
  const child = attach(state, 0x410006, 1, 1, 2, 2)
  paint(state, child, 0x00ff0000)
  compose(state)
  take_screen_damage(state)
  child.mapped = false
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [{ x: 1, y: 1, width: 2, height: 2 }], 'the vacated rect is dirty')
  compose_damage(state, damage)
  await settle(state)
  assert.deepEqual(at(state, 1, 1), [0xff, 0xff, 0xff, 0xff], 'the wallpaper shows through again')
})

await test('shrinking a window repaints outside the new geometry', async () => {
  const state = headless_state()
  const child = attach(state, 0x410007, 0, 0, 2, 2)
  paint(state, child, 0x00ff0000)
  compose(state)
  take_screen_damage(state)
  child.width = 1
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [
    { x: 0, y: 0, width: 2, height: 2 },
    { x: 0, y: 0, width: 1, height: 2 },
  ], 'the old and new geometry are both dirty')
  compose_damage(state, damage)
  await settle(state)
  assert.deepEqual(at(state, 0, 0), [0, 0, 0xff, 0xff], 'the surviving column keeps the window')
  assert.deepEqual(at(state, 1, 0), [0xff, 0xff, 0xff, 0xff], 'the shrunk column returns to the wallpaper')
})

await test('the wallpaper is rasterised once and then blitted', async () => {
  const state = headless_state()
  const child = attach(state, 0x410005, 0, 0, 2, 2)
  paint(state, child, 0x00ff0000)
  compose(state)
  await settle(state)
  const wallpaper = state.backend.wallpaper.image
  const renderer = renderer_of(state)
  paint(state, child, 0x0000ff00)
  state.pendingDamage.push({ drawable: child.id, x: 0, y: 0, width: 1, height: 1 })
  const damage = take_screen_damage(state)
  compose_damage(state, damage)
  const rebuilt = renderer.ops.filter((op) => op.target === wallpaper)
  assert.equal(rebuilt.length, 0, 'no tile or fill targets the wallpaper layer again')
  assert.equal(state.backend.wallpaper.image, wallpaper, 'the cached layer is reused')
  await settle(state)
})

await test('cursor motion damages both corners of the move', async () => {
  const state = headless_state()
  const renderer = renderer_of(state)
  state.cursorImage = renderer.image(2, 2)
  state.cursor = { width: 2, height: 2, hotspotX: 0, hotspotY: 0 }
  state.cursorVisible = true
  state.input.pointer = { x: 1, y: 1 }
  take_screen_damage(state)
  state.input.pointer = { x: 4, y: 2 }
  const damage = take_screen_damage(state)
  assert.deepEqual(damage, [
    { x: 1, y: 1, width: 2, height: 2 },
    { x: 4, y: 2, width: 2, height: 2 },
  ], 'the old and new pointer rects are dirty')
})

await test('damage to a non-window drawable does not force a full repaint', async () => {
  const state = headless_state()
  const pixmap = { type: 'pixmap', id: 0x420001, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
  state.resources.set(pixmap.id, pixmap)
  state.pendingDamage.push({ drawable: pixmap.id, x: 0, y: 0, width: 2, height: 2 })
  assert.deepEqual(take_screen_damage(state), [], 'offscreen pixmap damage is not screen damage')
  state.resources.get(state.screen.root).attributes.backgroundPixmap = pixmap.id
  state.pendingDamage.push({ drawable: pixmap.id, x: 0, y: 0, width: 2, height: 2 })
  assert.deepEqual(take_screen_damage(state), [{ x: 0, y: 0, width: WIDTH, height: HEIGHT }],
    'wallpaper pixels dirty the whole screen')
})
