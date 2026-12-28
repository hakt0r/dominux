// cursor-render — cursor pixels keep their transparency and premultiplied
// values through the software compositor and the DRM cursor plane upload.

import { assert, test } from 'test:runner'
import { cursor_from_pixmaps, set_cursor } from '../src/backend/cursor.js'
import { compose } from '../src/backend/compositor.js'
import { renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { create_state } from '../src/server/state.js'

const BACKDROP = 0x00102030
const ARROW_SIZE = 32
let next_id = 0x530000

const headless = () => {
  const state = create_state({ width: 320, height: 200 })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.resources.get(state.screen.root).attributes.backgroundPixel = BACKDROP
  state.input.pointer = { x: 100, y: 100 }
  return state
}

const read_pixel = async (state, renderer, x, y) => {
  const pixels = await renderer.readback(state.backend.scanoutImage, { x, y, width: 1, height: 1 })
  return [...pixels]
}

const origin_of = (state) => ({
  x: Math.round(state.input.pointer.x) - state.cursor.hotspotX,
  y: Math.round(state.input.pointer.y) - state.cursor.hotspotY,
})

const find_pixel = (pixels, width, pick) => {
  for (let index = 0; index < pixels.length; index += 4) {
    const bgra = [...pixels.subarray(index, index + 4)]
    if (pick(bgra)) return { x: (index / 4) % width, y: Math.floor(index / 4 / width), bgra }
  }
  return null
}

const over = (backdrop, [b, g, r, a]) => {
  const alpha = a / 255
  const mix = (source, dest) => Math.min(255, Math.round(Math.round((source * a) / 255) + dest * (1 - alpha)))
  return [mix(b, backdrop[0]), mix(g, backdrop[1]), mix(r, backdrop[2]), 255]
}

const upload_pixmap = async (state, width, height, bytes) => {
  const record = { type: 'pixmap', id: next_id++, width, height, depth: 32, attributes: {}, children: [] }
  state.resources.set(record.id, record)
  const image = drawable_image(state, record)
  const renderer = renderer_of(state)
  await renderer.upload(image, { x: 0, y: 0, width, height, stride: width * 4, bytes: Uint8Array.from(bytes) })
  return record
}

const hourglass_pixels = () => {
  const clear = [0, 0, 0, 0]
  const opaque = [0, 0, 255, 255]
  const half = [128, 128, 128, 128]
  return [
    clear,
    opaque,
    opaque,
    opaque,
    clear,
    clear,
    clear,
    half,
    clear,
    clear,
    clear,
    clear,
    half,
    clear,
    clear,
    clear,
    clear,
    half,
    clear,
    clear,
    clear,
    opaque,
    opaque,
    opaque,
    clear,
  ].flat()
}

await test('the bundled arrow composites with transparent corners over the backdrop', async () => {
  const state = headless()
  set_cursor(state, 'default')
  const renderer = renderer_of(state)
  compose(state)
  const backdrop = await read_pixel(state, renderer, 5, 5)
  const origin = origin_of(state)
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x, origin.y),
    backdrop,
    'the transparent white corner leaves the backdrop visible',
  )
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + ARROW_SIZE - 1, origin.y + ARROW_SIZE - 1),
    backdrop,
    'the far transparent corner leaves the backdrop visible',
  )
  const body = find_pixel(
    state.cursorPixels,
    ARROW_SIZE,
    (pixel) => pixel[3] === 255 && pixel[0] + pixel[1] + pixel[2] === 0,
  )
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + body.x, origin.y + body.y),
    [0, 0, 0, 255],
    'the opaque arrow body is black',
  )
  const edge = find_pixel(state.cursorPixels, ARROW_SIZE, (pixel) => pixel[3] > 0 && pixel[3] < 255)
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + edge.x, origin.y + edge.y),
    over(backdrop, edge.bgra),
    'a semi-transparent edge blends premultiplied',
  )
})

await test('the bundled arrow upload for the DRM cursor plane is premultiplied', async () => {
  const state = headless()
  set_cursor(state, 'default')
  const renderer = renderer_of(state)
  const pixels = await renderer.readback(state.cursorImage, { x: 0, y: 0, width: ARROW_SIZE, height: ARROW_SIZE })
  assert.deepEqual([...pixels.subarray(0, 4)], [0, 0, 0, 0], 'the transparent white corner becomes transparent black')
  const edge = find_pixel(state.cursorPixels, ARROW_SIZE, (pixel) => pixel[3] > 0 && pixel[3] < 255)
  const at = (edge.y * ARROW_SIZE + edge.x) * 4
  const premultiplied = [0, 1, 2].map((channel) => Math.round((edge.bgra[channel] * edge.bgra[3]) / 255))
  assert.deepEqual(
    [...pixels.subarray(at, at + 4)],
    [...premultiplied, edge.bgra[3]],
    'the semi-transparent edge is premultiplied in the cursor plane image',
  )
})

await test('the built-in hourglass keeps its transparent background and solid body', async () => {
  const state = headless()
  set_cursor(state, 'wait')
  const renderer = renderer_of(state)
  compose(state)
  const backdrop = await read_pixel(state, renderer, 5, 5)
  const origin = origin_of(state)
  assert.deepEqual(await read_pixel(state, renderer, origin.x, origin.y), backdrop, 'the corner stays backdrop')
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + 11, origin.y + 2),
    [255, 255, 255, 255],
    'the hourglass core is white',
  )
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + 11, origin.y + 1),
    [0, 0, 0, 255],
    'the hourglass rim is dark',
  )
})

await test('an ARGB hourglass cursor keeps transparency and premultiplies for both paths', async () => {
  const state = headless()
  const source = await upload_pixmap(state, 5, 5, hourglass_pixels())
  await cursor_from_pixmaps(state, source, null, null, null, 2, 2)
  const renderer = renderer_of(state)
  compose(state)
  const backdrop = await read_pixel(state, renderer, 5, 5)
  const origin = origin_of(state)
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x, origin.y),
    backdrop,
    'the transparent background leaves the backdrop visible',
  )
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + 1, origin.y),
    [0, 0, 255, 255],
    'the opaque hourglass body keeps its colour',
  )
  const straight = state.cursorPixels.subarray((2 * 5 + 2) * 4, (2 * 5 + 2) * 4 + 4)
  assert.deepEqual(
    await read_pixel(state, renderer, origin.x + 2, origin.y + 2),
    over(backdrop, [...straight]),
    'the half-alpha body blends premultiplied',
  )
  const hardware = await renderer.readback(state.cursorImage, { x: 0, y: 0, width: 5, height: 5 })
  assert.deepEqual([...hardware.subarray(0, 4)], [0, 0, 0, 0], 'the DRM cursor image has transparent corners')
  const at = (2 * 5 + 2) * 4
  assert.deepEqual([...hardware.subarray(at, at + 4)], [128, 128, 128, 128], 'the DRM cursor image is premultiplied')
})
