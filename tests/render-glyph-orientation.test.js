// render-glyph-orientation — RENDER glyph rows are top-down like the protocol
// and a mask never paints outside its glyph box; core 1px lines stay on their
// own pixel row.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { CORE, GC } from 'rt:x11/server/protocol/opcodes.js'
import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const WIDTH = 8
const HEIGHT = 6
const TARGET = 0x300001
const PICTURE = 0x300002
const SOURCE = 0x300003
const GLYPH_SET = 0x300004
const PIXMAP = 0x300011
const GC_ID = 0x300012

const the_null = () => null
const the_error = (error) => error

const try_vulkan = async () => {
  const ctx = await create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await create_renderer(ctx).catch(the_error)
  return renderer instanceof Error ? null : renderer
}

const vulkan = await try_vulkan()

const open = (use_vk, width = WIDTH, height = HEIGHT) => {
  const state = create_state({ width, height, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  if (use_vk) {
    const scanout = vulkan.image(width, height)
    const root = state.resources.get(state.screen.root)
    state.backend.renderer = vulkan
    state.backend.scanoutImage = scanout
    root.image = scanout
    root.imageWidth = width
    root.imageHeight = height
  }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  const render = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes[9]
  return { state, client, render }
}

const color = (red, green, blue, alpha = 0xffff) => [...u16(red), ...u16(green), ...u16(blue), ...u16(alpha)]

const create_pixmap = (state, client, id, depth, width, height) =>
  send(
    state,
    client,
    request(CORE.CreatePixmap, depth, [...u32(id), ...u32(ROOT_WINDOW), ...u16(width), ...u16(height)]),
  )

const create_picture = (state, client, render, id, drawable, depth) =>
  send(state, client, request(render, 4, [...u32(id), ...u32(drawable), ...u32(picture_format(depth).id), ...u32(0)]))

const clear_target = (state, client, render, src, dst, width, height) =>
  send(
    state,
    client,
    request(render, 8, [
      0,
      0,
      0,
      0,
      ...u32(src),
      ...u32(0),
      ...u32(dst),
      ...i16(0),
      ...i16(0),
      ...i16(0),
      ...i16(0),
      ...i16(0),
      ...i16(0),
      ...u16(width),
      ...u16(height),
    ]),
  )

const solid = (state, client, render, id, rgb, alpha = 0xffff) =>
  send(state, client, request(render, 33, [...u32(id), ...color(...rgb, alpha)]))

const create_glyph_set = (state, client, render, id, format) =>
  send(state, client, request(render, 17, [...u32(id), ...u32(format)]))

const add_glyph = (state, client, render, { width, height, bytes }) =>
  send(
    state,
    client,
    request(render, 20, [
      ...u32(GLYPH_SET),
      ...u32(1),
      ...u32(1),
      ...u16(width),
      ...u16(height),
      ...i16(0),
      ...i16(0),
      ...i16(width),
      ...i16(0),
      ...bytes,
    ]),
  )

const composite_glyph = (state, client, render, { x, y }) =>
  send(
    state,
    client,
    request(render, 23, [
      3,
      0,
      0,
      0,
      ...u32(SOURCE),
      ...u32(PICTURE),
      ...u32(0),
      ...u32(GLYPH_SET),
      ...i16(0),
      ...i16(0),
      1,
      0,
      0,
      0,
      ...i16(x),
      ...i16(y),
      1,
      0,
      0,
      0,
    ]),
  )

const readback = async (state, id, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

const at = (pixels, width, x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

const alpha_at = (pixels, width, x, y) => pixels[(y * width + x) * 4 + 3]

const a8_row = (width, row) => {
  const stride = (width + 3) & ~3
  const out = new Array(stride).fill(0)
  row.forEach((value, x) => {
    out[x] = value
  })
  return out
}

const argb_row = (row) => row.flatMap((coverage) => [0, 0, 0, coverage])

const glyph_scene = async (use_vk, { format, width, height, rows, source, alpha = 0xffff }) => {
  const { state, client, render } = open(use_vk)
  create_pixmap(state, client, TARGET, 32, WIDTH, HEIGHT)
  create_picture(state, client, render, PICTURE, TARGET, 32)
  solid(state, client, render, SOURCE, source, alpha)
  clear_target(state, client, render, SOURCE, PICTURE, WIDTH, HEIGHT)
  create_glyph_set(state, client, render, GLYPH_SET, picture_format(format).id)
  add_glyph(state, client, render, { width, height, bytes: rows.flat() })
  composite_glyph(state, client, render, { x: 2, y: 1 })
  return readback(state, TARGET, WIDTH, HEIGHT)
}

const check_outside = (pixels, box, width) => {
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const inside = x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
      if (inside) continue
      const pixel = at(pixels, width, x, y)
      assert.deepEqual(pixel, [0, 0, 0, 0], `no pixel outside the glyph box is painted at ${x},${y}`)
    }
  }
}

const run_a8 = async (use_vk) => {
  const coverage = [
    [0xff, 0x40, 0x00],
    [0x00, 0xff, 0x00],
    [0x80, 0xff, 0x80],
  ]
  const rows = coverage.map((row) => a8_row(3, row))
  const pixels = await glyph_scene(use_vk, { format: 8, width: 3, height: 3, rows, source: [0xffff, 0xffff, 0xffff] })
  check_outside(pixels, { x: 2, y: 1, width: 3, height: 3 }, WIDTH)
  assert.deepEqual(at(pixels, WIDTH, 2, 1), [0xff, 0xff, 0xff, 0xff], 'top-left glyph pixel is at the top-left')
  assert.equal(alpha_at(pixels, WIDTH, 3, 1), 0x40, 'the second column keeps its partial coverage')
  assert.equal(alpha_at(pixels, WIDTH, 4, 1), 0x00, 'the top-right glyph pixel is empty')
  assert.equal(alpha_at(pixels, WIDTH, 3, 2), 0xff, 'the middle glyph pixel stays in the middle')
  assert.equal(alpha_at(pixels, WIDTH, 2, 3), 0x80, 'the bottom-left pixel keeps its coverage')
  assert.equal(alpha_at(pixels, WIDTH, 4, 3), 0x80, 'the bottom-right pixel keeps coverage')
}

const run_argb = async (use_vk) => {
  const coverage = [
    [0xff, 0x80, 0x00],
    [0x00, 0xff, 0x00],
    [0x40, 0xff, 0x40],
  ]
  const rows = coverage.map((row) => argb_row(row))
  const pixels = await glyph_scene(use_vk, {
    format: 32,
    width: 3,
    height: 3,
    rows,
    source: [0xffff, 0xffff, 0xffff],
    alpha: 0x8000,
  })
  check_outside(pixels, { x: 2, y: 1, width: 3, height: 3 }, WIDTH)
  const top_left = at(pixels, WIDTH, 2, 1)
  const partial = at(pixels, WIDTH, 3, 1)
  const bottom_left = at(pixels, WIDTH, 2, 3)
  assert.equal(top_left[3], 0x80, 'the depth-32 glyph top-left maps to the top-left')
  assert.ok(Math.abs(partial[3] - 0x40) <= 2, `half coverage scales the source alpha (got ${partial[3]})`)
  assert.ok(Math.abs(bottom_left[3] - 0x20) <= 2, `the bottom-left partial pixel is in place (got ${bottom_left[3]})`)
  assert.equal(alpha_at(pixels, WIDTH, 3, 2), 0x80, 'the middle glyph pixel is covered')
  assert.deepEqual(at(pixels, WIDTH, 4, 1), [0, 0, 0, 0], 'an empty glyph pixel leaves the target clear')
  assert.ok(Math.abs(top_left[0] - top_left[3]) <= 2, 'premultiplied white keeps RGB equal to alpha')
}

await test('an A8 glyph keeps its top-down rows and paints only its box', async () => {
  await run_a8(false)
})

await test('a depth-32 glyph keeps its rows and alpha and paints only its box', async () => {
  await run_argb(false)
})

if (vulkan !== null) {
  await test('the Vulkan renderer agrees on the A8 glyph orientation', async () => {
    await run_a8(true)
  })
  await test('the Vulkan renderer agrees on the depth-32 glyph alpha', async () => {
    await run_argb(true)
  })
}

const line_scene = async (use_vk, points) => {
  const { state, client } = open(use_vk, 8, 8)
  create_pixmap(state, client, PIXMAP, 24, 8, 8)
  send(
    state,
    client,
    request(CORE.CreateGC, 0, [...u32(GC_ID), ...u32(PIXMAP), ...u32(GC.Foreground), ...u32(0x00ffffff)]),
  )
  send(
    state,
    client,
    request(CORE.PolyLine, 0, [
      ...u32(PIXMAP),
      ...u32(GC_ID),
      ...points.flatMap((point) => [...i16(point.x), ...i16(point.y)]),
    ]),
  )
  return readback(state, PIXMAP, 8, 8)
}

const run_line = async (use_vk) => {
  const pixels = await line_scene(use_vk, [{ x: 1, y: 2 }, { x: 5, y: 2 }])
  for (const x of [2, 3, 4]) {
    assert.equal(alpha_at(pixels, 8, x, 2), 0xff, `the line paints its own row at ${x},2`)
  }
  for (const y of [1, 3]) {
    for (let x = 0; x < 8; x++) assert.equal(alpha_at(pixels, 8, x, y), 0, `the 1px line leaks no pixel at ${x},${y}`)
  }
}

await test('a 1px core line stays on its pixel row', async () => {
  await run_line(false)
})

if (vulkan !== null) {
  await test('the Vulkan renderer keeps a 1px line on its pixel row', async () => {
    await run_line(true)
  })
}
