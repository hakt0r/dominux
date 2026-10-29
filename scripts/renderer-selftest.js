// renderer-selftest — boot the real Vulkan daemon path on lavapipe and verify
// fills, blits, masks, triangles, blending, clips, filters and readback.

import { writeFile } from 'rt:io'
import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'

const BLUE = 0xff0000ff
const RED = 0xffff0000
const WHITE = 0xffffffff
const GREEN = 0xff00ff00
const RED_RGB = { r: 1, g: 0, b: 0, a: 1 }
const GREEN_RGB = { r: 0, g: 1, b: 0, a: 1 }

const mask_bytes = () => {
  const bytes = new Uint8Array(16)
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      if (x === 1 || x === 2 || y === 1 || y === 2) bytes[y * 4 + x] = 255
    }
  }
  return bytes
}

const pixel = (bytes, width, x, y) => {
  const offset = (y * width + x) * 4
  return [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]
}

const expect_pixel = (label, bytes, width, x, y, wanted) => {
  const actual = pixel(bytes, width, x, y)
  const ok = actual.every((value, index) => value === wanted[index])
  if (!ok) throw new Error(`${label}: got [${actual}] at (${x},${y}), wanted [${wanted}]`)
}

const to_ppm = (bytes, width, height) => {
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`)
  const out = new Uint8Array(header.length + width * height * 3)
  out.set(header, 0)
  let offset = header.length
  for (let index = 0; index < width * height; index++) {
    out[offset++] = bytes[index * 4 + 2]
    out[offset++] = bytes[index * 4 + 1]
    out[offset++] = bytes[index * 4]
  }
  return out
}

const check_synchronous_image = async (renderer) => {
  const image = renderer.image(8, 8)
  if (image instanceof Promise || image instanceof Error) throw new Error('renderer.image must be synchronous')
  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: 8, height: 8, color: RED_RGB, op: 'src' })
  await renderer.flush()
  expect_pixel('sync image', await renderer.readback(image), 8, 3, 3, [0x00, 0x00, 0xff, 0xff])
  await renderer.free_image(image)
}

const check_multiple_targets = async (renderer) => {
  const first = renderer.image(8, 8)
  const second = renderer.image(8, 8)
  renderer.queue({ kind: 'fill', target: first, x: 0, y: 0, width: 8, height: 8, color: RED, op: 'src' })
  renderer.queue({ kind: 'fill', target: second, x: 0, y: 0, width: 8, height: 8, color: GREEN, op: 'src' })
  await renderer.flush()
  expect_pixel('multi target a', await renderer.readback(first), 8, 4, 4, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('multi target b', await renderer.readback(second), 8, 4, 4, [0x00, 0xff, 0x00, 0xff])
  await renderer.free_image(first)
  await renderer.free_image(second)
}

const check_clip = async (renderer) => {
  const image = renderer.image(8, 8)
  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: 8, height: 8, color: BLUE, op: 'src' })
  renderer.queue({
    kind: 'fill', target: image, x: 0, y: 0, width: 8, height: 8, color: RED, op: 'src',
    clip: { x: 2, y: 2, width: 4, height: 4 },
  })
  await renderer.flush()
  const bytes = await renderer.readback(image)
  expect_pixel('clip inside', bytes, 8, 3, 3, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('clip outside', bytes, 8, 1, 1, [0xff, 0x00, 0x00, 0xff])
  expect_pixel('clip corner', bytes, 8, 6, 6, [0xff, 0x00, 0x00, 0xff])
  await renderer.free_image(image)
}

const check_stride_upload = async (renderer) => {
  const image = renderer.image(8, 8)
  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: 8, height: 8, color: BLUE, op: 'src' })
  await renderer.flush()
  const stride = 16
  const bytes = new Uint8Array(stride * 2)
  for (let y = 0; y < 2; y++) {
    bytes.set([0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0xff, 0xff], y * stride)
  }
  await renderer.upload(image, { x: 1, y: 1, width: 2, height: 2, stride, bytes })
  await renderer.flush()
  const result = await renderer.readback(image)
  expect_pixel('stride pixel', result, 8, 1, 1, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('stride second', result, 8, 2, 2, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('stride padding', result, 8, 3, 1, [0xff, 0x00, 0x00, 0xff])
  await renderer.free_image(image)
}

const check_linear_filter = async (renderer) => {
  const source = renderer.image(2, 1)
  await renderer.upload(source, {
    x: 0, y: 0, width: 2, height: 1, stride: 8,
    bytes: new Uint8Array([0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00, 0xff]),
  })
  const image = renderer.image(4, 1)
  renderer.queue({
    kind: 'image', target: image, image: source,
    src: { x: 0, y: 0, width: 2, height: 1 }, dst: { x: 0, y: 0, width: 4, height: 1 },
    op: 'src', filter: 'linear',
  })
  await renderer.flush()
  const bytes = await renderer.readback(image)
  const first = pixel(bytes, 4, 1, 0)
  const last = pixel(bytes, 4, 2, 0)
  if (!(first[0] > 0 && first[2] > 0)) throw new Error(`linear first: got [${first}]`)
  if (!(last[0] > 0 && last[2] > 0)) throw new Error(`linear last: got [${last}]`)
  await renderer.free_image(source)
  await renderer.free_image(image)
}

const check_blit = async (renderer, image) => {
  const source = renderer.image(2, 2)
  await renderer.upload(source, {
    x: 0, y: 0, width: 2, height: 2, stride: 8,
    bytes: new Uint8Array([
      0x00, 0x00, 0xff, 0xff, 0x00, 0xff, 0x00, 0xff,
      0xff, 0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0xff,
    ]),
  })
  renderer.queue({
    kind: 'image', target: image, image: source,
    src: { x: 0, y: 0, width: 2, height: 2 }, dst: { x: 230, y: 100, width: 8, height: 8 },
    op: 'src',
  })
  return source
}

const check_image_mask = async (renderer) => {
  const texture = renderer.image(4, 4)
  const red = new Uint8Array(4 * 4 * 4)
  for (let offset = 0; offset < red.length; offset += 4) red.set([0x00, 0x00, 0xff, 0xff], offset)
  await renderer.upload(texture, { x: 0, y: 0, width: 4, height: 4, stride: 16, bytes: red })
  const mask = renderer.image(4, 4, 9)
  await renderer.upload(mask, { x: 0, y: 0, width: 4, height: 4, stride: 4, bytes: mask_bytes() })
  const image = renderer.image(8, 8)
  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: 8, height: 8, color: BLUE, op: 'src' })
  renderer.queue({
    kind: 'image', target: image, image: texture, mask,
    src: { x: 0, y: 0, width: 4, height: 4 }, dst: { x: 2, y: 2, width: 4, height: 4 }, op: 'over',
  })
  await renderer.flush()
  const bytes = await renderer.readback(image)
  expect_pixel('image mask cross', bytes, 8, 3, 3, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('image mask corner', bytes, 8, 2, 2, [0xff, 0x00, 0x00, 0xff])
  await renderer.free_image(texture)
  await renderer.free_image(mask)
  await renderer.free_image(image)
}

const main = async () => {
  const ctx = await create_vulkan()
  const renderer = await create_renderer(ctx)

  await check_synchronous_image(renderer)
  await check_multiple_targets(renderer)
  await check_clip(renderer)
  await check_stride_upload(renderer)
  await check_linear_filter(renderer)
  await check_image_mask(renderer)

  const image = renderer.image(256, 128)
  if (image instanceof Error) throw image

  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: 256, height: 128, color: BLUE, op: 'src' })
  renderer.queue({ kind: 'fill', target: image, x: 20, y: 20, width: 100, height: 60, color: RED, op: 'src' })
  renderer.queue({ kind: 'fill', target: image, x: 200, y: 0, width: 20, height: 20, color: GREEN_RGB, op: 'src' })
  renderer.queue({ kind: 'fill', target: image, x: 100, y: 110, width: 5, height: 5, color: RED, op: 'add' })
  renderer.queue({
    kind: 'triangles', target: image, op: 'src', color: { r: 1, g: 0, b: 1, a: 1 },
    vertices: [{ x: 180, y: 20 }, { x: 200, y: 20 }, { x: 190, y: 40 }],
  })

  const mask = renderer.image(4, 4, 9)
  await renderer.upload(mask, { x: 0, y: 0, width: 4, height: 4, stride: 4, bytes: mask_bytes() })
  const offsetMask = renderer.image(8, 8, 9)
  const offsetBytes = new Uint8Array(64)
  for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) offsetBytes[y * 8 + x + 4] = 255
  await renderer.upload(offsetMask, { x: 0, y: 0, width: 8, height: 8, stride: 8, bytes: offsetBytes })
  renderer.queue({
    kind: 'mask', target: image, mask,
    maskSrc: { x: 0, y: 0, width: 4, height: 4 }, dst: { x: 150, y: 40, width: 4, height: 4 },
    color: WHITE, op: 'over',
  })
  renderer.queue({
    kind: 'mask', target: image, mask: offsetMask,
    maskSrc: { x: 4, y: 0, width: 4, height: 4 }, dst: { x: 170, y: 40, width: 4, height: 4 },
    color: WHITE, op: 'over',
  })
  renderer.queue({
    kind: 'triangles', target: image, op: 'src',
    vertices: [
      [10, 100, 0, 1, 0, 1], [60, 100, 0, 1, 0, 1], [35, 80, 0, 1, 0, 1],
      [200, 60, 0, 1, 0, 1], [240, 60, 0, 1, 0, 1], [220, 100, 0, 1, 0, 1],
    ],
  })
  const blit = await check_blit(renderer, image)

  await renderer.flush()
  const bytes = await renderer.readback(image)

  expect_pixel('background', bytes, 256, 0, 0, [0xff, 0x00, 0x00, 0xff])
  expect_pixel('red rect', bytes, 256, 30, 30, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('mask corner', bytes, 256, 150, 40, [0xff, 0x00, 0x00, 0xff])
  expect_pixel('mask cross', bytes, 256, 151, 41, [0xff, 0xff, 0xff, 0xff])
  expect_pixel('triangle one', bytes, 256, 35, 90, [0x00, 0xff, 0x00, 0xff])
  expect_pixel('triangle two', bytes, 256, 220, 70, [0x00, 0xff, 0x00, 0xff])
  expect_pixel('object color', bytes, 256, 205, 5, [0x00, 0xff, 0x00, 0xff])
  expect_pixel('add blend', bytes, 256, 102, 112, [0xff, 0x00, 0xff, 0xff])
  expect_pixel('point triangle', bytes, 256, 190, 25, [0xff, 0x00, 0xff, 0xff])
  expect_pixel('mask offset in', bytes, 256, 170, 40, [0xff, 0xff, 0xff, 0xff])
  expect_pixel('mask offset out', bytes, 256, 172, 42, [0xff, 0x00, 0x00, 0xff])
  expect_pixel('blit red', bytes, 256, 232, 102, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('blit green', bytes, 256, 236, 102, [0x00, 0xff, 0x00, 0xff])
  expect_pixel('blit blue', bytes, 256, 232, 106, [0xff, 0x00, 0x00, 0xff])
  expect_pixel('blit white', bytes, 256, 236, 106, [0xff, 0xff, 0xff, 0xff])

  await writeFile('/tmp/dominux-render.ppm', to_ppm(bytes, 256, 128))

  await renderer.free_image(image)
  await renderer.free_image(mask)
  await renderer.free_image(offsetMask)
  await renderer.free_image(blit)
  await renderer.destroy()
  await ctx.destroy()
  console.log('renderer-selftest ok')
}

await main()
