// put-image-clip — PutImage honours GC clips, canvas bounds and XYBitmap;
// ClearArea tiles a background pixmap.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { CORE, CW, GC } from 'rt:x11/server/protocol/opcodes.js'
import { i16, request, setup_request, u16, u32 } from './wire.js'

const open = () => {
  const state = create_state({ width: 8, height: 4, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const draw = (state, client, packet) => {
  receive(state, client, packet)
  const output = take_output(client)
  assert.equal(output, null, 'the request is accepted')
}

const create_pixmap = (state, client, id, width, height, depth = 24) =>
  draw(
    state,
    client,
    request(CORE.CreatePixmap, depth, [...u32(id), ...u32(ROOT_WINDOW), ...u16(width), ...u16(height)]),
  )

const create_gc = (state, client, id, drawable) =>
  draw(state, client, request(CORE.CreateGC, 0, [...u32(id), ...u32(drawable), ...u32(0)]))

const change_gc = (state, client, id, mask, values) =>
  draw(state, client, request(CORE.ChangeGC, 0, [...u32(id), ...u32(mask), ...values.flatMap((value) => u32(value))]))

const set_clip = (state, client, gc, origin, rectangles) =>
  draw(
    state,
    client,
    request(CORE.SetClipRectangles, 0, [
      ...u32(gc),
      ...i16(origin.x),
      ...i16(origin.y),
      ...rectangles.flatMap((box) => [...i16(box.x), ...i16(box.y), ...u16(box.width), ...u16(box.height)]),
    ]),
  )

const put_image = (
  state,
  client,
  { format = 2, drawable, gc, width, height, dstX = 0, dstY = 0, depth = 24, pixels },
) =>
  draw(
    state,
    client,
    request(CORE.PutImage, format, [
      ...u32(drawable),
      ...u32(gc),
      ...u16(width),
      ...u16(height),
      ...i16(dstX),
      ...i16(dstY),
      0,
      depth,
      0,
      0,
      ...pixels,
    ]),
  )

const read = async (state, id, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

const at = (bytes, width, x, y) => [...bytes.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]
const bgra = (red, green, blue) => [blue, green, red, 0xff]

const solid_bytes = (width, height, pixel) => Array.from({ length: width * height }, () => pixel).flat()

await test('PutImage crops to the GC clip rectangles', async () => {
  const { state, client } = open()
  const target = 0x200001
  const gc = 0x200002
  create_pixmap(state, client, target, 8, 4)
  create_gc(state, client, gc, target)
  set_clip(state, client, gc, { x: 1, y: 1 }, [{ x: 0, y: 0, width: 2, height: 1 }])
  put_image(state, client, {
    drawable: target,
    gc,
    width: 4,
    height: 2,
    pixels: solid_bytes(4, 2, [0x33, 0x22, 0x11, 0x00]),
  })
  const pixels = await read(state, target, 8, 4)
  assert.deepEqual(at(pixels, 8, 1, 1), [0x33, 0x22, 0x11, 0xff], 'the clipped pixel is painted')
  assert.deepEqual(at(pixels, 8, 2, 1), [0x33, 0x22, 0x11, 0xff], 'the second clipped pixel is painted')
  assert.deepEqual(at(pixels, 8, 0, 0), [0, 0, 0, 0], 'outside the clip stays untouched')
  assert.deepEqual(at(pixels, 8, 3, 1), [0, 0, 0, 0], 'past the clip stays untouched')
})

await test('PutImage crops a negative destination to the drawable bounds', async () => {
  const { state, client } = open()
  const target = 0x200003
  const gc = 0x200004
  create_pixmap(state, client, target, 4, 2)
  create_gc(state, client, gc, target)
  const pixels = [
    bgra(1, 2, 3),
    bgra(4, 5, 6),
    bgra(7, 8, 9),
    bgra(10, 11, 12),
    bgra(13, 14, 15),
    bgra(16, 17, 18),
    bgra(19, 20, 21),
    bgra(22, 23, 24),
    bgra(25, 26, 27),
    bgra(28, 29, 30),
    bgra(31, 32, 33),
    bgra(34, 35, 36),
  ].flatMap((entry) => [entry[0], entry[1], entry[2], 0])
  put_image(state, client, { drawable: target, gc, width: 4, height: 3, dstX: -2, dstY: -1, pixels })
  const readback = await read(state, target, 4, 2)
  assert.deepEqual(at(readback, 4, 0, 0), bgra(19, 20, 21), 'source (2,1) lands at (0,0)')
  assert.deepEqual(at(readback, 4, 1, 0), bgra(22, 23, 24), 'source (3,1) lands at (1,0)')
  assert.deepEqual(at(readback, 4, 2, 0), [0, 0, 0, 0], 'the out-of-bounds x part is dropped')
  assert.deepEqual(at(readback, 4, 0, 1), bgra(31, 32, 33), 'source (2,2) lands on the bottom row')
  assert.deepEqual(at(readback, 4, 1, 1), bgra(34, 35, 36), 'source (3,2) lands next to it')
})

await test('XYBitmap PutImage sets a depth-1 bitmap and its pixels', async () => {
  const { state, client } = open()
  const target = 0x200005
  const gc = 0x200006
  create_pixmap(state, client, target, 8, 1, 1)
  create_gc(state, client, gc, target)
  put_image(state, client, {
    format: 0,
    drawable: target,
    gc,
    width: 8,
    height: 1,
    depth: 1,
    pixels: [0b10100000, 0, 0, 0],
  })
  const record = state.resources.get(target)
  assert.deepEqual([...record.bitmap], [1, 0, 1, 0, 0, 0, 0, 0], 'the bitmap shadow holds the bits')
  const readback = await read(state, target, 8, 1)
  assert.deepEqual(at(readback, 8, 0, 0), [0xff, 0xff, 0xff, 0xff], 'a set bit is white')
  assert.deepEqual(at(readback, 8, 1, 0), [0, 0, 0, 0], 'a clear bit is transparent')
  assert.deepEqual(at(readback, 8, 2, 0), [0xff, 0xff, 0xff, 0xff], 'the next set bit is white')
})

await test('XYBitmap PutImage expands through GC foreground and background', async () => {
  const { state, client } = open()
  const target = 0x200007
  const gc = 0x200008
  create_pixmap(state, client, target, 4, 1)
  create_gc(state, client, gc, target)
  change_gc(state, client, gc, GC.Foreground | GC.Background, [0x00112233, 0x00445566])
  put_image(state, client, {
    format: 0,
    drawable: target,
    gc,
    width: 4,
    height: 1,
    depth: 1,
    pixels: [0b10100000, 0, 0, 0],
  })
  const readback = await read(state, target, 4, 1)
  assert.deepEqual(at(readback, 4, 0, 0), bgra(0x11, 0x22, 0x33), 'bit 1 uses the foreground')
  assert.deepEqual(at(readback, 4, 1, 0), bgra(0x44, 0x55, 0x66), 'bit 0 uses the background')
  assert.deepEqual(at(readback, 4, 2, 0), bgra(0x11, 0x22, 0x33), 'the pattern continues')
  assert.deepEqual(at(readback, 4, 3, 0), bgra(0x44, 0x55, 0x66))
})

await test('ClearArea tiles a background pixmap from the window origin', async () => {
  const { state, client } = open()
  const WINDOW = 0x200010
  const PIXMAP = 0x200011
  create_pixmap(state, client, PIXMAP, 2, 2)
  renderer_of(state).queue({
    kind: 'upload',
    image: drawable_image(state, state.resources.get(PIXMAP)),
    x: 0,
    y: 0,
    width: 2,
    height: 2,
    stride: 8,
    bytes: new Uint8Array([
      0x01,
      0x02,
      0x03,
      0xff,
      0x04,
      0x05,
      0x06,
      0xff,
      0x07,
      0x08,
      0x09,
      0xff,
      0x0a,
      0x0b,
      0x0c,
      0xff,
    ]),
  })
  draw(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(WINDOW),
      ...u32(ROOT_WINDOW),
      ...u16(0),
      ...u16(0),
      ...u16(4),
      ...u16(2),
      ...u16(0),
      ...u16(1),
      ...u32(0),
      ...u32(CW.BackPixel),
      ...u32(0),
    ]),
  )
  draw(
    state,
    client,
    request(CORE.ChangeWindowAttributes, 0, [
      ...u32(WINDOW),
      ...u32(CW.BackPixmap),
      ...u32(PIXMAP),
    ]),
  )
  draw(
    state,
    client,
    request(CORE.ClearArea, 0, [
      ...u32(WINDOW),
      ...i16(1),
      ...i16(0),
      ...u16(2),
      ...u16(2),
    ]),
  )
  const readback = await read(state, WINDOW, 4, 2)
  assert.deepEqual(at(readback, 4, 1, 0), [0x04, 0x05, 0x06, 0xff], 'the tile is phased to the window origin')
  assert.deepEqual(at(readback, 4, 2, 0), [0x01, 0x02, 0x03, 0xff], 'the next tile restarts the pattern')
  assert.deepEqual(at(readback, 4, 1, 1), [0x0a, 0x0b, 0x0c, 0xff], 'the second tile row is used')
  assert.deepEqual(at(readback, 4, 3, 0), [0, 0, 0, 0xff], 'outside the clear area stays the background pixel')
})
