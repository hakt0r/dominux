// vk-parity — the software renderer and the Vulkan renderer must agree byte for
// byte on the same draw operations. Vulkan is optional: without an ICD the
// whole file reports skipped.

import { test } from 'test:runner'
import { copy, fill, image as paint_image, paint_text8, renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { compose } from '../src/backend/compositor.js'
import { pair, parity, upload_rgba, vulkan, window_of } from './vk-parity-helpers.js'

if (vulkan !== null) {
  await test('draws interleaved with uploads keep their order', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const target = window_of(state_side, 4, 2, 0x600050)
      fill(state_side, target, { x: 0, y: 0, width: 4, height: 2 }, 0x00ff0000, 'src')
      const image = drawable_image(state_side, target)
      renderer_of(state_side).queue({
        kind: 'upload',
        image,
        x: 1,
        y: 0,
        width: 2,
        height: 1,
        stride: 8,
        bytes: new Uint8Array([0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0xff, 0xff]),
      })
      fill(state_side, target, { x: 0, y: 1, width: 1, height: 1 }, 0x00ffffff, 'src')
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('interleaved upload', state, { soft: targets.soft.image, vk: targets.vk.image }, 4, 2)
  })

  await test('a copy between drawables sees the state at its place in the queue', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const source = window_of(state_side, 4, 2, 0x600051)
      const target = window_of(state_side, 4, 2, 0x600052)
      fill(state_side, source, { x: 0, y: 0, width: 4, height: 2 }, 0x00ff0000, 'src')
      copy(state_side, target, source, { x: 0, y: 0, width: 4, height: 2 }, { x: 0, y: 0, width: 4, height: 2 })
      fill(state_side, source, { x: 0, y: 0, width: 4, height: 2 }, 0x000000ff, 'src')
      return { source, target }
    }
    const built = { soft: build('soft'), vk: build('vk') }
    await parity('interleaved copy target', state, { soft: built.soft.target.image, vk: built.vk.target.image }, 4, 2)
    await parity('interleaved copy source', state, { soft: built.soft.source.image, vk: built.vk.source.image }, 4, 2)
  })

  await test('compositing a drawable onto itself agrees', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 4, 4, 0x60006a)
      upload_rgba(
        state[side],
        drawable_image(state[side], target),
        4,
        4,
        new Uint8Array([
          0x10,
          0x20,
          0x30,
          0x00,
          0x40,
          0x50,
          0x60,
          0x00,
          0x70,
          0x80,
          0x90,
          0x00,
          0xa0,
          0xb0,
          0xc0,
          0x00,
          0x11,
          0x21,
          0x31,
          0x00,
          0x41,
          0x51,
          0x61,
          0x00,
          0x71,
          0x81,
          0x91,
          0x00,
          0xa1,
          0xb1,
          0xc1,
          0x00,
          0x12,
          0x22,
          0x32,
          0x00,
          0x42,
          0x52,
          0x62,
          0x00,
          0x72,
          0x82,
          0x92,
          0x00,
          0xa2,
          0xb2,
          0xc2,
          0x00,
          0x13,
          0x23,
          0x33,
          0x00,
          0x43,
          0x53,
          0x63,
          0x00,
          0x73,
          0x83,
          0x93,
          0x00,
          0xa3,
          0xb3,
          0xc3,
          0x00,
        ]),
      )
      paint_image(
        state[side],
        target,
        target,
        { x: 1, y: 1, width: 2, height: 2 },
        { x: 0, y: 0, width: 2, height: 2 },
        'over',
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('self composite', state, { soft: targets.soft.image, vk: targets.vk.image }, 4, 4)
  })

  await test('an overlapping copy within one image agrees', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 4, 4, 0x600068)
      const image = drawable_image(state[side], target)
      const bytes = new Uint8Array(4 * 4 * 4)
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          const offset = (y * 4 + x) * 4
          bytes[offset] = x * 20 + y * 5
          bytes[offset + 1] = x * 10
          bytes[offset + 2] = y * 30
          bytes[offset + 3] = 0xff
        }
      }
      renderer_of(state[side]).queue({ kind: 'upload', image, x: 0, y: 0, width: 4, height: 4, stride: 16, bytes })
      copy(state[side], target, target, { x: 0, y: 0, width: 3, height: 3 }, { x: 1, y: 1, width: 3, height: 3 })
      return image
    }
    const images = { soft: build('soft'), vk: build('vk') }
    await parity('overlapping copy', state, { soft: images.soft, vk: images.vk }, 4, 4)
  })

  await test('a non-overlapping copy within one image agrees', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 4, 4, 0x600067)
      const image = drawable_image(state[side], target)
      const bytes = new Uint8Array(4 * 4 * 4)
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) {
          const offset = (y * 4 + x) * 4
          bytes[offset] = x * 20 + y * 5
          bytes[offset + 1] = x * 10
          bytes[offset + 2] = y * 30
          bytes[offset + 3] = 0xff
        }
      }
      renderer_of(state[side]).queue({ kind: 'upload', image, x: 0, y: 0, width: 4, height: 4, stride: 16, bytes })
      copy(state[side], target, target, { x: 0, y: 0, width: 2, height: 2 }, { x: 2, y: 2, width: 2, height: 2 })
      return image
    }
    const images = { soft: build('soft'), vk: build('vk') }
    await parity('non-overlapping copy', state, { soft: images.soft, vk: images.vk }, 4, 4)
  })

  await test('resizing a drawable preserves its old content', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 2, 2, 0x600069)
      upload_rgba(
        state[side],
        drawable_image(state[side], target),
        2,
        2,
        new Uint8Array([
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
        ]),
      )
      target.width = 4
      return drawable_image(state[side], target)
    }
    const images = { soft: build('soft'), vk: build('vk') }
    await parity('resize preserve', state, { soft: images.soft, vk: images.vk }, 4, 2)
  })

  await test('glyph text agrees', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 16, 8, 0x600030)
      paint_text8(state[side], target, { values: { foreground: 0x0000ff00 } }, 1, 1, new TextEncoder().encode('AB'))
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('glyph text', state, { soft: targets.soft.image, vk: targets.vk.image })
  })

  await test('cursor overlay agrees', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const renderer = renderer_of(state_side)
      const cursor = renderer.image(2, 2)
      upload_rgba(
        state_side,
        cursor,
        2,
        2,
        new Uint8Array([
          0xff,
          0x00,
          0x00,
          0xff,
          0x00,
          0xff,
          0x00,
          0x80,
          0x00,
          0x00,
          0xff,
          0x40,
          0xff,
          0xff,
          0xff,
          0x00,
        ]),
      )
      state_side.cursorImage = cursor
      state_side.cursor = { width: 2, height: 2, hotspotX: 0, hotspotY: 0 }
      state_side.cursorVisible = true
      state_side.input.pointer.x = 3
      state_side.input.pointer.y = 2
      compose(state_side)
    }
    build('soft')
    build('vk')
    await parity('cursor overlay', state, { soft: state.soft.backend.scanoutImage, vk: state.vk.backend.scanoutImage })
  })
}
