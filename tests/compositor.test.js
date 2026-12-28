// compositor — window content reaching the scanout, including XRGB alpha handling.

import { assert, test } from 'test:runner'
import { copy, renderer_of } from '../src/server/render_ops.js'
import { drawable_image, window_background } from '../src/server/drawables.js'
import { compose } from '../src/backend/compositor.js'
import { create_state } from '../src/server/state.js'
import { change_property } from 'rt:x11/server/properties.js'

const headless_state = () => {
  const state = create_state({ width: 16, height: 8 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const attach_child = (state, id, width, height, { x = 0, y = 0, depth = 24 } = {}) => {
  const record = {
    type: 'window',
    id,
    width,
    height,
    depth,
    visual: 0x21,
    parent: state.screen.root,
    mapped: true,
    class: 1,
    x,
    y,
    borderWidth: 0,
    children: [],
    painted: true,
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const client_bytes = (width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    bytes[index * 4] = 0x33
    bytes[index * 4 + 1] = 0x22
    bytes[index * 4 + 2] = 0x11
  }
  return bytes
}

const upload = (renderer, image, width, height) =>
  renderer.queue({
    kind: 'upload',
    image,
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes: client_bytes(width, height),
  })

const upload_pixels = (renderer, image, width, height, bytes) =>
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4, bytes })

const scanout = async (state, renderer, width, height) =>
  renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width, height })

await test('a depth-24 window replaces the backdrop despite a zero alpha byte', async () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const child = attach_child(state, 0x400001, 4, 2)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 4, 2)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 4, 2)
  assert.deepEqual([...pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'XRGB content replaces the white backdrop')
})

await test('only depth-32 drawables keep their alpha channel', () => {
  const state = headless_state()
  const xrgb = attach_child(state, 0x400002, 4, 2)
  const argb = attach_child(state, 0x400004, 4, 2, { depth: 32 })
  assert.equal(drawable_image(state, xrgb).opaque, true, 'depth 24 has no alpha channel')
  assert.equal(drawable_image(state, argb).opaque, false, 'depth 32 keeps alpha')
})

await test('a child window is clipped to the parent screen bounds', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400003, 8, 4, { x: 12 })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 16, 1)
  assert.deepEqual([...pixels.subarray(44, 48)], [0, 0, 0, 0xff], 'the column before the window stays background')
  assert.deepEqual([...pixels.subarray(48, 52)], [0x33, 0x22, 0x11, 0xff], 'the visible column is composited')
})

await test('a window border is drawn on all four edges', async () => {
  const state = headless_state()
  const child = attach_child(state, 0x400005, 8, 4)
  child.borderWidth = 2
  child.attributes.borderPixel = 0x00ff00
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  assert.equal(compose(state), true, 'compose accepts the software backend')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 12, 8)
  const at = (x, y) => [...pixels.subarray((y * 12 + x) * 4, (y * 12 + x) * 4 + 4)]
  assert.deepEqual(at(0, 0), [0, 0xff, 0, 0xff], 'top-left border')
  assert.deepEqual(at(11, 0), [0, 0xff, 0, 0xff], 'top-right border')
  assert.deepEqual(at(0, 7), [0, 0xff, 0, 0xff], 'bottom-left border')
  assert.deepEqual(at(11, 7), [0, 0xff, 0, 0xff], 'bottom-right border')
  assert.deepEqual(at(5, 3), [0x33, 0x22, 0x11, 0xff], 'client content stays inside the border')
})

await test('copy forwards raw pixels instead of blending the alpha channel', async () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const pixmap = { type: 'pixmap', id: 0x500001, width: 2, height: 1, depth: 24, attributes: {}, children: [] }
  state.resources.set(pixmap.id, pixmap)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, pixmap), 2, 1)
  const root = state.resources.get(state.screen.root)
  const box = { x: 0, y: 0, width: 2, height: 1 }
  assert.equal(compose(state), true, 'compose clears the scanout to the root background')
  await renderer.flush({ wait: true })
  copy(state, root, pixmap, box, box)
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 2, 1)
  assert.deepEqual([...pixels.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'copy ignores source alpha')
})

await test('the root wallpaper pixmap is tiled across the scanout', async () => {
  const state = headless_state()
  const renderer = renderer_of(state)
  const pixmap = { type: 'pixmap', id: 0x500002, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
  state.resources.set(pixmap.id, pixmap)
  const bytes = new Uint8Array([
    0x10,
    0x20,
    0x30,
    0xff,
    0x40,
    0x50,
    0x60,
    0xff,
    0x70,
    0x80,
    0x90,
    0xff,
    0xa0,
    0xb0,
    0xc0,
    0xff,
  ])
  upload_pixels(renderer, drawable_image(state, pixmap), 2, 2, bytes)
  const root = state.resources.get(state.screen.root)
  root.attributes.backgroundPixmap = pixmap.id
  window_background(state, root)
  assert.equal(compose(state), true, 'compose paints the root wallpaper')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 4, 3)
  const at = (x, y) => [...pixels.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)]
  assert.deepEqual(at(0, 0), [0x10, 0x20, 0x30, 0xff], 'first tile pixel')
  assert.deepEqual(at(1, 0), [0x40, 0x50, 0x60, 0xff], 'second tile pixel')
  assert.deepEqual(at(2, 0), at(0, 0), 'the tile repeats horizontally')
  assert.deepEqual(at(0, 1), [0x70, 0x80, 0x90, 0xff], 'second tile row')
  assert.deepEqual(at(0, 2), at(0, 0), 'the tile repeats vertically')
  assert.deepEqual(at(3, 2), at(1, 0), 'bottom-right tile pixel')
})

await test('a pixel-only change keeps a root wallpaper until the pixmap is cleared', async () => {
  const state = headless_state()
  const renderer = renderer_of(state)
  const pixmap = { type: 'pixmap', id: 0x500003, width: 2, height: 1, depth: 24, attributes: {}, children: [] }
  state.resources.set(pixmap.id, pixmap)
  upload_pixels(renderer, drawable_image(state, pixmap), 2, 1, new Uint8Array([1, 2, 3, 0xff, 4, 5, 6, 0xff]))
  const root = state.resources.get(state.screen.root)
  root.attributes.backgroundPixmap = pixmap.id
  window_background(state, root)
  assert.equal(compose(state), true, 'compose paints the root wallpaper')
  await renderer.flush({ wait: true })
  const first = await scanout(state, renderer, 4, 1)
  assert.deepEqual([...first.subarray(0, 4)], [1, 2, 3, 0xff], 'the wallpaper is painted first')
  root.attributes.backgroundPixel = 0x001500
  window_background(state, root)
  assert.equal(compose(state), true, 'compose still paints the wallpaper')
  await renderer.flush({ wait: true })
  const second = await scanout(state, renderer, 4, 1)
  assert.deepEqual([...second.subarray(0, 4)], [1, 2, 3, 0xff], 'a pixel-only change does not drop the wallpaper')
  root.attributes.backgroundPixmap = 0
  window_background(state, root)
  assert.equal(compose(state), true, 'compose falls back to the pixel')
  await renderer.flush({ wait: true })
  const third = await scanout(state, renderer, 4, 1)
  assert.deepEqual([...third.subarray(0, 4)], [0x00, 0x15, 0x00, 0xff], 'clearing the pixmap reveals the pixel')
})

await test('the root clears to its background pixel when no wallpaper is set', async () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x001500
  const renderer = renderer_of(state)
  assert.equal(compose(state), true, 'compose clears the root backdrop')
  await renderer.flush({ wait: true })
  const pixels = await scanout(state, renderer, 16, 8)
  assert.deepEqual([...pixels.subarray(0, 4)], [0x00, 0x15, 0x00, 0xff], 'the solid background pixel is used')
  assert.deepEqual(
    [...pixels.subarray((7 * 16 + 15) * 4, (7 * 16 + 15) * 4 + 4)],
    [0x00, 0x15, 0x00, 0xff],
    'the whole screen is the backdrop',
  )
})

const overlaps = (left, right) =>
  left.x < right.x + right.width && right.x < left.x + left.width &&
  left.y < right.y + right.height && right.y < left.y + left.height

const draws_of = (state) => renderer_of(state).ops.filter((op) => op.target === state.backend.scanoutImage)

const shown = (state, draws, record) => draws.find((op) => op.image === drawable_image(state, record))

await test('an opaque fullscreen window keeps the wallpaper from being blitted', () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const child = attach_child(state, 0x400010, 16, 8)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 16, 8)
  renderer.ops.length = 0
  assert.equal(compose(state), true, 'compose accepts the software backend')
  const draws = draws_of(state)
  const wallpaper = state.backend.wallpaper.image
  assert.equal(draws.some((op) => op.image === wallpaper), false, 'the covered wallpaper is not drawn')
  const content = shown(state, draws, child)
  assert.equal(content?.op, 'src', 'opaque content replaces the destination instead of blending')
  assert.equal(content?.opaque, true, 'the shader forces depth-24 alpha')
})

await test('an opaque window only hides the wallpaper pixels it covers', () => {
  const state = headless_state()
  const child = attach_child(state, 0x400011, 8, 4, { x: 4, y: 1 })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  renderer.ops.length = 0
  assert.equal(compose(state), true, 'compose accepts the software backend')
  const box = { x: 4, y: 1, width: 8, height: 4 }
  const wallpaper = state.backend.wallpaper.image
  const blits = draws_of(state).filter((op) => op.image === wallpaper)
  assert.ok(blits.length > 0, 'the visible wallpaper is still blitted')
  assert.equal(blits.some((op) => overlaps(op.clip, box)), false, 'no wallpaper texel under the window')
})

await test('a translucent window never culls what is beneath it', () => {
  const state = headless_state()
  const child = attach_child(state, 0x400012, 8, 4, { x: 4, y: 1, depth: 32 })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 8, 4)
  renderer.ops.length = 0
  assert.equal(compose(state), true, 'compose accepts the software backend')
  const box = { x: 4, y: 1, width: 8, height: 4 }
  const wallpaper = state.backend.wallpaper.image
  const blits = draws_of(state).filter((op) => op.image === wallpaper)
  assert.equal(shown(state, draws_of(state), child)?.op, 'over', 'translucent content blends')
  assert.equal(blits.some((op) => overlaps(op.clip, box)), true, 'the wallpaper still shows through')
})

await test('a window hidden under an opaque window is not drawn', () => {
  const state = headless_state()
  const bottom = attach_child(state, 0x400013, 16, 8)
  const top = attach_child(state, 0x400014, 16, 8)
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, bottom), 16, 8)
  upload(renderer, drawable_image(state, top), 16, 8)
  renderer.ops.length = 0
  assert.equal(compose(state), true, 'compose accepts the software backend')
  const draws = draws_of(state)
  assert.equal(shown(state, draws, bottom), undefined, 'the covered window draws nothing')
  assert.equal(shown(state, draws, top)?.op, 'src', 'the covering window is drawn')
})

await test('a border that peeks out from under an opaque window still draws', async () => {
  const state = headless_state()
  const bottom = attach_child(state, 0x400015, 8, 4, { x: 4, y: 2 })
  bottom.borderWidth = 1
  const top = attach_child(state, 0x400016, 8, 4, { x: 5, y: 3 })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, bottom), 8, 4)
  upload(renderer, drawable_image(state, top), 8, 4)
  renderer.ops.length = 0
  assert.equal(compose(state), true, 'compose accepts the software backend')
  const draws = draws_of(state)
  assert.equal(shown(state, draws, bottom), undefined, 'the covered content draws nothing')
  assert.ok(draws.some((op) => op.kind === 'fill'), 'the border ring is still drawn')
})

const declare_opaque = (state, window) => {
  const data = new Uint8Array(16)
  const view = new DataView(data.buffer)
  view.setUint32(8, window.width, true)
  view.setUint32(12, window.height, true)
  change_property(state, window, state.atoms.intern('_NET_WM_OPAQUE_REGION'), 6, 32, data, 0)
}

await test('a declared-opaque depth-32 window replaces the destination and culls the wallpaper', () => {
  const state = headless_state()
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const child = attach_child(state, 0x400017, 16, 8, { depth: 32 })
  const renderer = renderer_of(state)
  upload(renderer, drawable_image(state, child), 16, 8)
  declare_opaque(state, child)
  renderer.ops.length = 0
  assert.equal(compose(state), true, 'compose accepts the software backend')
  const draws = draws_of(state)
  assert.equal(shown(state, draws, child)?.op, 'src', 'opaque content replaces the destination instead of blending')
  assert.equal(draws.some((op) => op.image === state.backend.wallpaper.image), false, 'the covered wallpaper is culled')
})
