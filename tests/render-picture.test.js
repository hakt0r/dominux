// render-picture — filters, transforms, alpha maps and component-alpha sources.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { CORE, ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { CP } from 'rt:x11/server/protocol/render.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const WINDOW = 0x200020
const PICTURE = 0x200021
const SOURCE_PIXMAP = 0x200022
const SOURCE_PICTURE = 0x200023
const TARGET_PIXMAP = 0x200024
const TARGET_PICTURE = 0x200025
const SOLID = 0x200026
const ALPHA_PIXMAP = 0x200027
const ALPHA_PICTURE = 0x200028

const FIXED = 65536
const fixed = (value) => (Math.round(value * FIXED) >>> 0)
const color = (red, green, blue, alpha = 0xffff) => [...u16(red), ...u16(green), ...u16(blue), ...u16(alpha)]
const pixel = (red, green, blue, alpha = 0xff) => [blue, green, red, alpha]

const open = () => {
  const state = create_state({ width: 8, height: 8, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  const reply = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes
  return { state, client, render: reply[9] }
}

const create_window = (state, client, id) =>
  send(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(id),
      ...u32(ROOT_WINDOW),
      ...u16(0),
      ...u16(0),
      ...u16(8),
      ...u16(8),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(0),
    ]),
  )

const create_pixmap = (state, client, id, width, height, depth = 24) =>
  send(
    state,
    client,
    request(CORE.CreatePixmap, depth, [...u32(id), ...u32(ROOT_WINDOW), ...u16(width), ...u16(height)]),
  )

const upload = (state, id, width, height, pixels) =>
  renderer_of(state).queue({
    kind: 'upload',
    image: drawable_image(state, state.resources.get(id)),
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes: new Uint8Array(pixels.flat()),
  })

const create_picture = (state, client, render, id, drawable, depth, mask = 0, values = []) =>
  send(
    state,
    client,
    request(render, 4, [
      ...u32(id),
      ...u32(drawable),
      ...u32(picture_format(depth).id),
      ...u32(mask),
      ...values.flat(),
    ]),
  )

const solid = (state, client, render, id, rgb) =>
  send(state, client, request(render, 33, [...u32(id), ...color(...rgb)]))

const composite = (
  state,
  client,
  render,
  { op = 1, src, mask = 0, dst, srcX = 0, srcY = 0, maskX = 0, maskY = 0, dstX = 0, dstY = 0, width, height = 1 },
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

const set_filter = (state, client, render, id, name) =>
  send(state, client, request(render, 30, [...u32(id), ...u16(name.length), 0, 0, ...new TextEncoder().encode(name)]))

const set_transform = (state, client, render, id, matrix) =>
  send(state, client, request(render, 28, [...u32(id), ...matrix.flatMap((value) => u32(fixed(value)))]))

const change_picture = (state, client, render, id, mask, values) =>
  send(state, client, request(render, 5, [...u32(id), ...u32(mask), ...values]))

const read_pixels = async (state, id, width, height = 1) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

const at = (bytes, x, width, y = 0) => [...bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1]

const scene = (source_pixels, target_width = 4) => {
  const opened = open()
  const { state, client, render } = opened
  const source_width = source_pixels.length
  create_window(state, client, WINDOW)
  create_pixmap(state, client, SOURCE_PIXMAP, source_width, 1)
  upload(state, SOURCE_PIXMAP, source_width, 1, source_pixels)
  create_picture(state, client, render, SOURCE_PICTURE, SOURCE_PIXMAP, 24)
  create_pixmap(state, client, TARGET_PIXMAP, target_width, 1)
  create_picture(state, client, render, TARGET_PICTURE, TARGET_PIXMAP, 24)
  return { ...opened, target_width }
}

await test('QueryFilters advertises nearest/bilinear and their aliases', () => {
  const { state, client, render } = scene([pixel(255, 0, 0)])
  const reply = send(state, client, request(render, 29, [...u32(WINDOW)])).bytes
  const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength)
  assert.equal(reply[0], 1, 'QueryFilters replies')
  assert.equal(view.getUint32(8, true), 5, 'five aliases')
  assert.equal(view.getUint32(12, true), 5, 'five names')
  const aliases = Array.from({ length: 5 }, (_, index) => view.getUint16(32 + index * 2, true))
  assert.deepEqual(aliases, [0xffff, 0xffff, 0, 1, 1], 'fast/good/best point at the canonical filters')
  const decoder = new TextDecoder()
  const names = []
  for (let at = 44; names.length < 5;) {
    const length = reply[at]
    names.push(decoder.decode(reply.subarray(at + 1, at + 1 + length)))
    at += 1 + length
  }
  assert.deepEqual(names, ['nearest', 'bilinear', 'fast', 'good', 'best'])
})

await test('SetPictureFilter maps aliases and rejects unknown names', () => {
  const { state, client, render } = scene([pixel(255, 0, 0)])
  assert.equal(set_filter(state, client, render, SOURCE_PICTURE, 'good'), null, 'good is accepted')
  assert.equal(state.resources.get(SOURCE_PICTURE).values.filter, 'bilinear', 'good maps to bilinear')
  assert.equal(set_filter(state, client, render, SOURCE_PICTURE, 'NEAREST'), null, 'names are case-insensitive')
  assert.equal(state.resources.get(SOURCE_PICTURE).values.filter, 'nearest')
  const output = set_filter(state, client, render, SOURCE_PICTURE, 'bogus')
  assert.ok(output !== null, 'an unknown filter is rejected')
  assert.equal(output.bytes[1], ERROR.Match, 'with BadMatch')
})

await test('bilinear filtering interpolates a magnified source', async () => {
  const colours = [pixel(255, 0, 0), pixel(0, 255, 0), pixel(0, 0, 255), pixel(255, 255, 255)]
  const { state, client, render, target_width } = scene(colours, 2)
  set_transform(state, client, render, SOURCE_PICTURE, [2, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.equal(composite(state, client, render, { src: SOURCE_PICTURE, dst: TARGET_PICTURE, width: 2 }), null)
  const nearest = await read_pixels(state, TARGET_PIXMAP, target_width)
  assert.deepEqual(at(nearest, 0, target_width), pixel(0, 255, 0), 'nearest picks the green source pixel')

  create_pixmap(state, client, 0x200029, 2, 1)
  create_picture(state, client, render, 0x20002a, 0x200029, 24)
  set_filter(state, client, render, SOURCE_PICTURE, 'bilinear')
  assert.equal(composite(state, client, render, { src: SOURCE_PICTURE, dst: 0x20002a, width: 2 }), null)
  const filtered = await read_pixels(state, 0x200029, target_width)
  const mixed = at(filtered, 0, target_width)
  assert.ok(mixed[1] > 0 && mixed[2] > 0 && mixed[1] < 0xff, `the edge mixes red and green (got ${mixed})`)
})

await test('SetPictureTransform applies an axis-aligned scale and translation', async () => {
  const { state, client, render } = scene(
    [pixel(255, 0, 0), pixel(0, 255, 0), pixel(0, 0, 255), pixel(255, 255, 255)],
    2,
  )
  set_transform(state, client, render, SOURCE_PICTURE, [2, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.equal(composite(state, client, render, { src: SOURCE_PICTURE, dst: TARGET_PICTURE, width: 2 }), null)
  const scaled = await read_pixels(state, TARGET_PIXMAP, 2)
  assert.deepEqual(at(scaled, 0, 2), pixel(0, 255, 0), 'dest x=0 samples source x=1')
  assert.deepEqual(at(scaled, 1, 2), pixel(255, 255, 255), 'dest x=1 samples source x=3')

  create_pixmap(state, client, 0x200029, 2, 1)
  create_picture(state, client, render, 0x20002a, 0x200029, 24)
  set_transform(state, client, render, SOURCE_PICTURE, [1, 0, 1, 0, 1, 0, 0, 0, 1])
  assert.equal(composite(state, client, render, { src: SOURCE_PICTURE, dst: 0x20002a, width: 2 }), null)
  const moved = await read_pixels(state, 0x200029, 2)
  assert.deepEqual(at(moved, 0, 2), pixel(0, 255, 0), 'translation samples source x=1')
  assert.deepEqual(at(moved, 1, 2), pixel(0, 0, 255), 'translation samples source x=2')
})

await test('a mask picture transform scales mask sampling', async () => {
  const { state, client, render } = scene([pixel(255, 0, 0)], 2)
  create_pixmap(state, client, ALPHA_PIXMAP, 4, 1)
  upload(state, ALPHA_PIXMAP, 4, 1, [
    pixel(0, 0, 0, 0),
    pixel(0, 0, 0, 0xff),
    pixel(0, 0, 0, 0),
    pixel(0, 0, 0, 0xff),
  ])
  create_picture(state, client, render, ALPHA_PICTURE, ALPHA_PIXMAP, 24)
  solid(state, client, render, SOLID, [0xffff, 0xffff, 0xffff])
  set_transform(state, client, render, ALPHA_PICTURE, [2, 0, 0, 0, 1, 0, 0, 0, 1])
  assert.equal(
    composite(state, client, render, {
      src: SOLID,
      mask: ALPHA_PICTURE,
      dst: TARGET_PICTURE,
      width: 2,
    }),
    null,
  )
  const pixels = await read_pixels(state, TARGET_PIXMAP, 2)
  assert.deepEqual(at(pixels, 0, 2), [0xff, 0xff, 0xff, 0xff], 'dest x=0 sees mask x=1 (covered)')
  assert.deepEqual(at(pixels, 1, 2), [0xff, 0xff, 0xff, 0xff], 'dest x=1 sees mask x=3 (covered)')
})

await test('an alpha map replaces the solid source alpha', async () => {
  const { state, client, render } = scene([pixel(255, 0, 0)], 2)
  create_pixmap(state, client, ALPHA_PIXMAP, 2, 1)
  upload(state, ALPHA_PIXMAP, 2, 1, [pixel(0, 0, 0, 0), pixel(0, 0, 0, 0xff)])
  create_picture(state, client, render, ALPHA_PICTURE, ALPHA_PIXMAP, 24)
  solid(state, client, render, SOLID, [0xffff, 0, 0])
  change_picture(state, client, render, SOLID, CP.AlphaMap, [...u32(ALPHA_PICTURE)])
  create_pixmap(state, client, 0x200029, 2, 1)
  create_picture(state, client, render, 0x20002a, 0x200029, 24)
  assert.equal(composite(state, client, render, { src: SOLID, dst: 0x20002a, width: 2 }), null)
  const pixels = await read_pixels(state, 0x200029, 2)
  assert.deepEqual(at(pixels, 0, 2), [0, 0, 0, 0], 'alpha 0 leaves the first pixel clear')
  assert.deepEqual(at(pixels, 1, 2), [0, 0, 0xff, 0xff], 'alpha 1 paints the second pixel red')
})

await test('a component-alpha source is composited instead of rejected', async () => {
  const { state, client, render } = scene([pixel(255, 0, 0)], 2)
  solid(state, client, render, SOLID, [0xffff, 0, 0])
  assert.equal(change_picture(state, client, render, SOLID, CP.ComponentAlpha, [...u32(1)]), null)
  create_pixmap(state, client, 0x200029, 2, 1)
  create_picture(state, client, render, 0x20002a, 0x200029, 24)
  assert.equal(composite(state, client, render, { src: SOLID, dst: 0x20002a, width: 2 }), null)
  const pixels = await read_pixels(state, 0x200029, 2)
  assert.deepEqual(at(pixels, 0, 2), [0, 0, 0xff, 0xff], 'the solid fill is painted')
})

await test('identity matrices leave sampling unchanged', () => {
  const { state, client, render } = scene([pixel(255, 0, 0)], 2)
  assert.equal(set_transform(state, client, render, SOURCE_PICTURE, identity), null)
  const picture = state.resources.get(SOURCE_PICTURE)
  assert.equal(picture.transform[0], 1)
  assert.equal(picture.transform[8], 1)
})
