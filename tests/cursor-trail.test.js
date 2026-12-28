// cursor-trail — a moved sprite is erased by the box it was painted in.

import { assert, test } from 'test:runner'
import { compose_damage } from '../src/backend/compositor.js'
import { renderer_of } from '../src/server/render_ops.js'
import { take_screen_damage } from '../src/server/damage-frame.js'
import { create_state } from '../src/server/state.js'

const WIDTH = 20
const HEIGHT = 10
const INK = [0xff, 0x00, 0xff, 0xff]

const headless_state = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  return state
}

const terminal = (state) => {
  const id = 0x430001
  const record = {
    type: 'window',
    id,
    width: WIDTH,
    height: HEIGHT,
    depth: 24,
    visual: 0x21,
    parent: state.screen.root,
    mapped: true,
    class: 1,
    x: 0,
    y: 0,
    borderWidth: 0,
    children: [],
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  const renderer = renderer_of(state)
  const image = renderer.image(WIDTH, HEIGHT)
  renderer.queue({
    kind: 'fill',
    target: image,
    x: 0,
    y: 0,
    width: WIDTH,
    height: HEIGHT,
    color: { r: 0, g: 0, b: 0, a: 1 },
    op: 'src',
  })
  return record
}

const sprite = (state, width, height, hotspotX, hotspotY) => {
  const renderer = renderer_of(state)
  const image = renderer.image(width, height)
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) bytes.set(INK, index * 4)
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4, bytes })
  state.cursorImage = image
  state.cursor = { width, height, hotspotX, hotspotY }
  state.cursorVisible = true
}

const settle = (state) => renderer_of(state).flush({ wait: true })
const pixels_of = (state) => state.backend.scanoutImage.pixels

const at = (state, x, y) => {
  const offset = (y * WIDTH + x) * 4
  return [...pixels_of(state).subarray(offset, offset + 4)]
}

const frame = async (state) => {
  const damage = take_screen_damage(state)
  compose_damage(state, damage)
  await settle(state)
  return damage
}

const same = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])

const inked = (state) => {
  const found = []
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) if (same(at(state, x, y), INK)) found.push(`${x},${y}`)
  }
  return found
}

await test('a moved cursor leaves no ink along the path it took', async () => {
  const state = headless_state()
  terminal(state)
  sprite(state, 2, 2, 0, 0)
  state.input.pointer = { x: 1, y: 1 }
  await frame(state)
  for (const [x, y] of [[3, 2], [5, 4], [8, 4], [11, 7], [13, 7]]) {
    state.input.pointer = { x, y }
    await frame(state)
  }
  assert.deepEqual(inked(state), ['13,7', '14,7', '13,8', '14,8'], 'only the final cell carries cursor ink')
})

await test('a cursor image or hotspot change repaints the sprite it replaced', async () => {
  const state = headless_state()
  terminal(state)
  sprite(state, 2, 2, 0, 0)
  state.input.pointer = { x: 4, y: 4 }
  await frame(state)
  assert.deepEqual(inked(state), ['4,4', '5,4', '4,5', '5,5'], 'the first sprite is painted')
  sprite(state, 3, 1, 2, 0)
  const damage = await frame(state)
  assert.deepEqual(
    damage,
    [{ x: 2, y: 4, width: 2, height: 1 }, { x: 4, y: 4, width: 2, height: 2 }],
    'the old and new boxes are dirty once each, without overlap',
  )
  assert.deepEqual(inked(state), ['2,4', '3,4', '4,4'], 'the replaced sprite is gone')
})

await test('switching the pointer to the hardware plane erases the software sprite', async () => {
  const state = headless_state()
  terminal(state)
  sprite(state, 2, 2, 0, 0)
  state.input.pointer = { x: 6, y: 3 }
  await frame(state)
  assert.deepEqual(inked(state), ['6,3', '7,3', '6,4', '7,4'], 'the compositor owns the pointer')
  state.backend.cursorInHardware = true
  const damage = await frame(state)
  assert.deepEqual(damage, [{ x: 6, y: 3, width: 2, height: 2 }], 'the vacated box is dirty once')
  assert.deepEqual(inked(state), [], 'the sprite is gone from the scanout')
  assert.deepEqual(await frame(state), [], 'and is not damaged again')
})
