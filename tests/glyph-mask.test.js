// glyph-mask — cairo draws component-alpha text by rendering the glyph into a
// depth-8 pixmap, then compositing that pixmap back as a source with
// PictOpOutReverse followed by PictOpAdd. A depth-8 pixmap is an alpha mask,
// never an opaque colour surface, so its coverage must survive the round trip.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { CORE } from 'rt:x11/server/protocol/opcodes.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const MASK = 0x200301
const TARGET = 0x200302
const MASK_PICTURE = 0x200303
const TARGET_PICTURE = 0x200304
const WHITE = 0x200305
const CYAN = 0x200306
const INK = 0x200307
const GLYPH_SET = 0x200308

const SIZE = 4
const COVERAGE = [255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 0, 0, 255]
const CYAN_RGB = [34, 211, 238]
const INK_RGB = [8, 8, 15]
const TOLERANCE = 3

const the_null = () => null
const the_error = (error) => error

const try_vulkan = async () => {
  const ctx = await create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await create_renderer(ctx).catch(the_error)
  return renderer instanceof Error ? null : renderer
}

const vulkan = await try_vulkan()

const open = (use_vk) => {
  const state = create_state({ width: SIZE, height: SIZE, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  if (use_vk) {
    const scanout = vulkan.image(SIZE, SIZE)
    const root = state.resources.get(state.screen.root)
    state.backend.renderer = vulkan
    state.backend.scanoutImage = scanout
    root.image = scanout
    root.imageWidth = SIZE
    root.imageHeight = SIZE
  }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const extension_major = (state, client, name) =>
  send(state, client, request(CORE.QueryExtension, 0, named_body(name))).bytes[9]

const color = (red, green, blue, alpha = 0xffff) => [...u16(red), ...u16(green), ...u16(blue), ...u16(alpha)]

const create_pixmap = (state, client, id, depth) =>
  send(state, client, request(CORE.CreatePixmap, depth, [...u32(id), ...u32(ROOT_WINDOW), ...u16(SIZE), ...u16(SIZE)]))

const create_picture = (state, client, render, id, drawable, depth) =>
  send(state, client, request(render, 4, [...u32(id), ...u32(drawable), ...u32(picture_format(depth).id), ...u32(0)]))

const solid = (state, client, render, id, rgb) =>
  send(state, client, request(render, 33, [...u32(id), ...color(...rgb)]))

const composite = (
  state,
  client,
  render,
  { op, src, mask = 0, dst, srcX = 0, srcY = 0, maskX = 0, maskY = 0, dstX = 0, dstY = 0, width = SIZE, height = SIZE },
) =>
  send(
    state,
    client,
    request(render, 8, [
      op,
      0,
      0,
      0,
      ...u32(src),
      ...u32(mask),
      ...u32(dst),
      ...i16(srcX),
      ...i16(srcY),
      ...i16(maskX),
      ...i16(maskY),
      ...i16(dstX),
      ...i16(dstY),
      ...u16(width),
      ...u16(height),
    ]),
  )

const glyph_body = () => {
  const rows = []
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) rows.push(COVERAGE[y * SIZE + x])
  return [
    ...u32(GLYPH_SET),
    ...u32(1),
    ...u32(1),
    ...u16(SIZE),
    ...u16(SIZE),
    ...i16(0),
    ...i16(0),
    ...i16(SIZE),
    ...i16(0),
    ...rows,
  ]
}

const draw_glyph = (state, client, render) =>
  send(
    state,
    client,
    request(render, 23, [
      3,
      0,
      0,
      0,
      ...u32(WHITE),
      ...u32(MASK_PICTURE),
      ...u32(0),
      ...u32(GLYPH_SET),
      ...i16(0),
      ...i16(0),
      1,
      0,
      0,
      0,
      ...i16(0),
      ...i16(0),
      1,
    ]),
  )

const pixel = (bytes, x, y) => {
  const offset = (y * SIZE + x) * 4
  return { b: bytes[offset], g: bytes[offset + 1], r: bytes[offset + 2], a: bytes[offset + 3] }
}

const close_to = (actual, expected) =>
  [actual.r, actual.g, actual.b].every((value, index) => Math.abs(value - expected[index]) <= TOLERANCE)

const run = async (use_vk) => {
  const { state, client } = open(use_vk)
  const render = extension_major(state, client, 'RENDER')

  create_pixmap(state, client, MASK, 8)
  create_pixmap(state, client, TARGET, 32)
  create_picture(state, client, render, MASK_PICTURE, MASK, 8)
  create_picture(state, client, render, TARGET_PICTURE, TARGET, 32)
  solid(state, client, render, WHITE, [0xffff, 0xffff, 0xffff])
  solid(state, client, render, CYAN, [0x2222, 0xd3d3, 0xeeee])
  solid(state, client, render, INK, [0x0808, 0x0808, 0x0f0f])
  send(state, client, request(render, 17, [...u32(GLYPH_SET), ...u32(picture_format(8).id)]))
  send(state, client, request(render, 20, glyph_body()))
  draw_glyph(state, client, render)

  composite(state, client, render, { op: 1, src: CYAN, dst: TARGET_PICTURE })
  composite(state, client, render, { op: 8, src: MASK_PICTURE, dst: TARGET_PICTURE })
  composite(state, client, render, { op: 12, src: INK, mask: MASK_PICTURE, dst: TARGET_PICTURE })

  const mask = state.resources.get(MASK)
  assert.equal(drawable_image(state, mask).opaque, false, 'a depth-8 alpha pixmap keeps its alpha channel')

  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  const target = state.resources.get(TARGET)
  const pixels = await renderer.readback(drawable_image(state, target), { x: 0, y: 0, width: SIZE, height: SIZE })

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const covered = COVERAGE[y * SIZE + x] === 255
      const expected = covered ? INK_RGB : CYAN_RGB
      const at = pixel(pixels, x, y)
      assert.ok(
        close_to(at, expected),
        `${x},${y} keeps ${covered ? 'the ink' : 'the background'} (got ${JSON.stringify(at)})`,
      )
    }
  }
  return { pixels, mask }
}

await test('a depth-8 glyph mask keeps per-pixel coverage through OutReverse and Add', async () => {
  await run(false)
})

await test('the Vulkan renderer agrees on the component-alpha glyph mask', async () => {
  if (vulkan === null) return
  const { pixels } = await run(true)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const covered = COVERAGE[y * SIZE + x] === 255
      assert.ok(
        close_to(pixel(pixels, x, y), covered ? INK_RGB : CYAN_RGB),
        `${x},${y} matches the software glyph mask`,
      )
    }
  }
})
