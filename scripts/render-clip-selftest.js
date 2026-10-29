// render-clip-selftest — drive the RENDER handlers against a real Vulkan
// renderer: a clip list, a directional linear gradient and the repeat modes.

import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { make_ctx } from '../src/server/ctx.js'
import { reader } from '../src/protocol/reader.js'
import { RENDER, PICT_OP } from '../src/protocol/render.js'
import { drawable_image } from '../src/server/drawables.js'

const BLUE = 0xff0000ff
const RED = 0xffff0000
const GREEN = 0xff00ff00
const DEST = 0x400001
const BASE_PICTURE = 0x400010
const CLIP_PICTURE = 0x400011
const GRADIENT_PICTURE = 0x400020
const NORMAL_SOURCE = 0x400002
const NORMAL_PICTURE = 0x400030
const REFLECT_PICTURE = 0x400031
const SOLID_SOURCE = 0x400040
const SOLID_MASK = 0x400041

const u8 = (value) => [value & 0xff]
const u16 = (value) => [value & 0xff, (value >>> 8) & 0xff]
const i16 = (value) => u16(value & 0xffff)
const u32 = (value) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff]
const i32 = (value) => u32(value >>> 0)
const pad = (count) => new Array(count).fill(0)
const fixed = (value) => Math.round(value * 65536)

const pixel = (bytes, width, x, y) => {
  const offset = (y * width + x) * 4
  return [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]]
}

const expect_pixel = (label, bytes, width, x, y, wanted) => {
  const actual = pixel(bytes, width, x, y)
  const ok = actual.every((value, index) => value === wanted[index])
  if (!ok) throw new Error(`${label}: got [${actual}] at (${x},${y}), wanted [${wanted}]`)
}

const expect_near = (label, bytes, width, x, y, channel, threshold, above) => {
  const actual = pixel(bytes, width, x, y)[channel]
  const ok = above ? actual >= threshold : actual <= threshold
  if (!ok) throw new Error(`${label}: channel ${channel} = ${actual} at (${x},${y})`)
}

const main = async () => {
  const ctx = await create_vulkan()
  const renderer = await create_renderer(ctx)
  const state = create_state({ config: { noauth: true } })
  install_extensions(state)
  state.backend = { renderer, vulkan: ctx }
  const client = { id: 1, little: true, out: [] }
  const extension = state.byName.get('RENDER')
  let sequence = 0

  const call = (minor, body) => {
    const packet = new Uint8Array(4 + body.length)
    packet[0] = extension.major
    packet[1] = minor
    new DataView(packet.buffer).setUint16(2, packet.length / 4, true)
    packet.set(body, 4)
    const request = { opcode: extension.major, data: minor, seq: (sequence += 1), packet, fds: [], r: reader(packet.subarray(4), true) }
    const result = extension.extension.handle(make_ctx(state, client, request, extension))
    if (result !== null && result !== undefined) {
      const error = result.bytes[1]
      throw new Error(`RENDER minor ${minor} failed with X error ${error}`)
    }
    return result
  }

  const create_picture = (id, drawable, repeat) => {
    const values = repeat === undefined ? [...u32(0)] : [...u32(1), ...u32(repeat)]
    call(RENDER.CreatePicture, [...u32(id), ...u32(drawable), ...u32(4), ...values])
  }

  const rectangle = (x, y, width, height) => [...i16(x), ...i16(y), ...u16(width), ...u16(height)]

  const fill_rectangles = (picture, color, boxes) => {
    call(RENDER.FillRectangles, [...u8(PICT_OP.Src), ...pad(3), ...u32(picture), ...u32(color), ...boxes.flat()])
  }

  const composite = (op, source, mask, destination, srcX, srcY, dstX, dstY, width, height) => {
    call(RENDER.Composite, [
      ...u8(op), ...pad(3), ...u32(source), ...u32(mask), ...u32(destination),
      ...i16(srcX), ...i16(srcY), ...i16(0), ...i16(0), ...i16(dstX), ...i16(dstY),
      ...u16(width), ...u16(height),
    ])
  }

  const pixmap = { type: 'pixmap', id: DEST, width: 64, height: 64, depth: 24, fd: -1, drawable: true }
  state.resources.set(DEST, pixmap)
  const source_pixmap = { type: 'pixmap', id: NORMAL_SOURCE, width: 2, height: 1, depth: 24, fd: -1, drawable: true }
  state.resources.set(NORMAL_SOURCE, source_pixmap)

  create_picture(BASE_PICTURE, DEST)
  create_picture(CLIP_PICTURE, DEST)

  fill_rectangles(BASE_PICTURE, BLUE, [rectangle(0, 0, 64, 64)])

  call(RENDER.SetPictureClipRectangles, [...u32(CLIP_PICTURE), ...i16(0), ...i16(0), ...rectangle(0, 0, 16, 64), ...rectangle(32, 0, 16, 64)])
  fill_rectangles(CLIP_PICTURE, RED, [rectangle(0, 0, 64, 64)])

  await renderer.flush()
  const clipBytes = await renderer.readback(drawable_image(state, pixmap), { x: 0, y: 0, width: 64, height: 64 })
  expect_pixel('clip first rect', clipBytes, 64, 8, 8, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('clip gap', clipBytes, 64, 24, 8, [0xff, 0x00, 0x00, 0xff])
  expect_pixel('clip second rect', clipBytes, 64, 40, 60, [0x00, 0x00, 0xff, 0xff])
  expect_pixel('clip after', clipBytes, 64, 60, 60, [0xff, 0x00, 0x00, 0xff])

  call(RENDER.CreateLinearGradient, [
    ...u32(GRADIENT_PICTURE), ...i32(fixed(0)), ...i32(fixed(0)), ...i32(fixed(64)), ...i32(fixed(0)), ...u32(2),
    ...i32(fixed(0)), ...u16(0xffff), ...u16(0), ...u16(0), ...u16(0xffff),
    ...i32(fixed(1)), ...u16(0), ...u16(0), ...u16(0xffff), ...u16(0xffff),
  ])
  composite(PICT_OP.Src, GRADIENT_PICTURE, 0, BASE_PICTURE, 0, 0, 0, 0, 64, 64)

  await renderer.flush()
  const gradientBytes = await renderer.readback(drawable_image(state, pixmap), { x: 0, y: 0, width: 64, height: 64 })
  expect_near('gradient left', gradientBytes, 64, 1, 8, 2, 240, true)
  expect_near('gradient left blue', gradientBytes, 64, 1, 8, 0, 15, false)
  expect_near('gradient right', gradientBytes, 64, 62, 8, 2, 15, false)
  expect_near('gradient right blue', gradientBytes, 64, 62, 8, 0, 240, true)
  expect_pixel('gradient is horizontal', gradientBytes, 64, 32, 2, pixel(gradientBytes, 64, 32, 60))

  const sourceImage = drawable_image(state, source_pixmap)
  await renderer.upload(sourceImage, {
    x: 0, y: 0, width: 2, height: 1, stride: 8,
    bytes: new Uint8Array([0x00, 0x00, 0xff, 0xff, 0x00, 0xff, 0x00, 0xff]),
  })

  create_picture(NORMAL_PICTURE, NORMAL_SOURCE, 1)
  create_picture(REFLECT_PICTURE, NORMAL_SOURCE, 3)
  composite(PICT_OP.Src, NORMAL_PICTURE, 0, BASE_PICTURE, 0, 0, 0, 20, 8, 1)
  composite(PICT_OP.Src, REFLECT_PICTURE, 0, BASE_PICTURE, 0, 0, 0, 22, 8, 1)

  await renderer.flush()
  const repeatBytes = await renderer.readback(drawable_image(state, pixmap), { x: 0, y: 20, width: 8, height: 3 })
  const row = (yy) => Array.from({ length: 8 }, (unused, x) => {
    const value = pixel(repeatBytes, 8, x, yy)
    return value[2] > 128 ? 'R' : 'G'
  }).join('')
  if (row(0) !== 'RGRGRGRG') throw new Error(`RepeatNormal row: got ${row(0)}`)
  if (row(2) !== 'RGGRRGGR') throw new Error(`RepeatReflect row: got ${row(2)}`)

  call(RENDER.CreateSolidFill, [...u32(SOLID_SOURCE), ...u16(0xffff), ...u16(0), ...u16(0), ...u16(0xffff)])
  call(RENDER.CreateSolidFill, [...u32(SOLID_MASK), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...u16(0x8000)])
  fill_rectangles(BASE_PICTURE, BLUE, [rectangle(0, 40, 8, 8)])
  composite(PICT_OP.Over, SOLID_SOURCE, SOLID_MASK, BASE_PICTURE, 0, 0, 0, 40, 8, 8)

  await renderer.flush()
  const maskBytes = await renderer.readback(drawable_image(state, pixmap), { x: 0, y: 40, width: 8, height: 1 })
  expect_near('solid mask red', maskBytes, 8, 2, 0, 2, 96, true)
  expect_near('solid mask blue', maskBytes, 8, 2, 0, 0, 96, true)

  await renderer.destroy()
  await ctx.destroy()
  console.log('render-clip-selftest ok')
}

await main()
