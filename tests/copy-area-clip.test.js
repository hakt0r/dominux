// copy-area-clip — CopyArea clips its source, GC clips and plane mask; CopyPlane
// expands a bitmap plane through the GC foreground and background.

import { assert, test } from 'test:runner'
import { CORE, ERROR, GC } from 'rt:x11/server/protocol/opcodes.js'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { i16, request, send, setup_request, u16, u32 } from './wire.js'

const open = () => {
  const state = create_state({ width: 8, height: 8, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const create_pixmap = (state, client, id, depth, width, height) => {
  assert.equal(send(state, client, request(CORE.CreatePixmap, depth, [
    ...u32(id), ...u32(ROOT_WINDOW), ...u16(width), ...u16(height),
  ])), null, 'CreatePixmap is accepted')
}

const create_gc = (state, client, id, drawable, mask = 0, values = []) => {
  assert.equal(send(state, client, request(CORE.CreateGC, 0, [
    ...u32(id), ...u32(drawable), ...u32(mask), ...values.flatMap((value) => u32(value)),
  ])), null, 'CreateGC is accepted')
}

const change_gc = (state, client, id, mask, values) => {
  assert.equal(send(state, client, request(CORE.ChangeGC, 0, [
    ...u32(id), ...u32(mask), ...values.flatMap((value) => u32(value)),
  ])), null, 'ChangeGC is accepted')
}

const set_clip = (state, client, gc, rectangles) => {
  assert.equal(send(state, client, request(CORE.SetClipRectangles, 0, [
    ...u32(gc), ...i16(0), ...i16(0),
    ...rectangles.flatMap((box) => [...i16(box.x), ...i16(box.y), ...u16(box.width), ...u16(box.height)]),
  ])), null, 'SetClipRectangles is accepted')
}

const put_bitmap = (state, client, drawable, gc, width, height, bytes) =>
  assert.equal(send(state, client, request(CORE.PutImage, 0, [
    ...u32(drawable), ...u32(gc), ...u16(width), ...u16(height), ...i16(0), ...i16(0),
    0, 1, 0, 0, ...bytes,
  ])), null, 'PutImage is accepted')

const copy_area = (state, client, src, dst, gc, srcX, srcY, dstX, dstY, width, height) =>
  send(state, client, request(CORE.CopyArea, 0, [
    ...u32(src), ...u32(dst), ...u32(gc),
    ...i16(srcX), ...i16(srcY), ...i16(dstX), ...i16(dstY), ...u16(width), ...u16(height),
  ]))

const upload = (state, id, width, height, bytes) => {
  renderer_of(state).queue({
    kind: 'upload',
    image: drawable_image(state, state.resources.get(id)),
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes,
  })
}

const readback = async (state, id, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

const at = (pixels, width, x, y) => [...pixels.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)]

const GREEN = [0, 0xff, 0, 0xff]

const source_pixels = () => {
  const pixels = new Uint8Array(4 * 2 * 4)
  for (let index = 0; index < 4 * 2; index++) {
    pixels.set([index + 1, index + 20, index + 40, 0xff], index * 4)
  }
  return pixels
}

const green_pixels = (width, height) => {
  const pixels = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) pixels.set(GREEN, index * 4)
  return pixels
}

const setup_copy = () => {
  const { state, client } = open()
  const src = client.base | 1
  const dst = client.base | 2
  const gc = client.base | 3
  create_pixmap(state, client, src, 24, 4, 2)
  create_pixmap(state, client, dst, 24, 4, 2)
  create_gc(state, client, gc, dst)
  upload(state, src, 4, 2, source_pixels())
  upload(state, dst, 4, 2, green_pixels(4, 2))
  return { state, client, src, dst, gc }
}

await test('CopyArea leaves destination pixels outside the source untouched', async () => {
  const { state, client, src, dst, gc } = setup_copy()
  copy_area(state, client, src, dst, gc, 2, 0, 0, 0, 4, 2)
  const pixels = await readback(state, dst, 4, 2)
  assert.deepEqual(at(pixels, 4, 0, 0), [3, 22, 42, 0xff], 'source (2,0) lands at (0,0)')
  assert.deepEqual(at(pixels, 4, 1, 0), [4, 23, 43, 0xff], 'source (3,0) lands at (1,0)')
  assert.deepEqual(at(pixels, 4, 2, 0), GREEN, 'past the source edge is not duplicated')
  assert.deepEqual(at(pixels, 4, 3, 0), GREEN, 'the last column keeps its old pixel')
  assert.deepEqual(at(pixels, 4, 2, 1), GREEN, 'the second row is clipped too')
})

await test('CopyArea respects SetClipRectangles', async () => {
  const { state, client, src, dst, gc } = setup_copy()
  set_clip(state, client, gc, [{ x: 1, y: 0, width: 2, height: 1 }])
  copy_area(state, client, src, dst, gc, 0, 0, 0, 0, 4, 2)
  const pixels = await readback(state, dst, 4, 2)
  assert.deepEqual(at(pixels, 4, 0, 0), GREEN, 'outside the clip stays')
  assert.deepEqual(at(pixels, 4, 1, 0), [2, 21, 41, 0xff], 'inside the clip is copied')
  assert.deepEqual(at(pixels, 4, 2, 0), [3, 22, 42, 0xff], 'the clip follows the source column')
  assert.deepEqual(at(pixels, 4, 3, 0), GREEN, 'past the clip stays')
  assert.deepEqual(at(pixels, 4, 1, 1), GREEN, 'outside the clipped row stays')
})

await test('CopyArea respects a depth-1 clip mask', async () => {
  const { state, client, src, dst, gc } = setup_copy()
  const mask = client.base | 4
  const maskGc = client.base | 5
  create_pixmap(state, client, mask, 1, 4, 2)
  create_gc(state, client, maskGc, mask)
  put_bitmap(state, client, mask, maskGc, 4, 2, [0x0d, 0, 0, 0, 0x06, 0, 0, 0])
  change_gc(state, client, gc, GC.ClipMask, [mask])
  copy_area(state, client, src, dst, gc, 0, 0, 0, 0, 4, 2)
  const pixels = await readback(state, dst, 4, 2)
  assert.deepEqual(at(pixels, 4, 0, 0), [1, 20, 40, 0xff], 'mask bit 0 copies the first column')
  assert.deepEqual(at(pixels, 4, 1, 0), GREEN, 'a clear mask bit leaves the destination')
  assert.deepEqual(at(pixels, 4, 2, 0), [3, 22, 42, 0xff], 'mask bit 2 copies its column')
  assert.deepEqual(at(pixels, 4, 0, 1), GREEN, 'row 1 mask bit 0 is clear')
  assert.deepEqual(at(pixels, 4, 1, 1), [6, 25, 45, 0xff], 'row 1 mask bit 1 copies')
})

await test('CopyPlane expands a bitmap through the GC colours', async () => {
  const { state, client } = open()
  const src = client.base | 1
  const dst = client.base | 2
  const gc = client.base | 3
  const maskGc = client.base | 4
  create_pixmap(state, client, src, 1, 4, 1)
  create_pixmap(state, client, dst, 24, 4, 1)
  create_gc(state, client, maskGc, src)
  put_bitmap(state, client, src, maskGc, 4, 1, [0x05, 0, 0, 0])
  create_gc(state, client, gc, dst, GC.Foreground | GC.Background, [0x00ff0000, 0x000000ff])
  const output = send(state, client, request(CORE.CopyPlane, 0, [
    ...u32(src), ...u32(dst), ...u32(gc),
    ...i16(0), ...i16(0), ...i16(0), ...i16(0), ...u16(4), ...u16(1), ...u32(1),
  ]))
  assert.notEqual(output, null, 'CopyPlane answers the graphics-exposures request')
  const pixels = await readback(state, dst, 4, 1)
  assert.deepEqual(at(pixels, 4, 0, 0), [0, 0, 0xff, 0xff], 'bit 1 uses the foreground')
  assert.deepEqual(at(pixels, 4, 1, 0), [0xff, 0, 0, 0xff], 'bit 0 uses the background')
  assert.deepEqual(at(pixels, 4, 2, 0), [0, 0, 0xff, 0xff], 'the next set bit uses the foreground')
  assert.deepEqual(at(pixels, 4, 3, 0), [0xff, 0, 0, 0xff], 'the last clear bit uses the background')
})

await test('CopyPlane rejects a bit plane other than 1 for a bitmap', () => {
  const { state, client } = open()
  const src = client.base | 1
  const dst = client.base | 2
  const gc = client.base | 3
  create_pixmap(state, client, src, 1, 4, 1)
  create_pixmap(state, client, dst, 24, 4, 1)
  create_gc(state, client, gc, dst)
  const output = send(state, client, request(CORE.CopyPlane, 0, [
    ...u32(src), ...u32(dst), ...u32(gc),
    ...i16(0), ...i16(0), ...i16(0), ...i16(0), ...u16(4), ...u16(1), ...u32(2),
  ]))
  assert.ok(output !== null, 'an error packet is returned')
  assert.equal(output.bytes[0], 0, 'it is an X error')
  assert.equal(output.bytes[1], ERROR.Value, 'invalid plane is BadValue')
})
