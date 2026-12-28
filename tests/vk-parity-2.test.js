// vk-parity — the software renderer and the Vulkan renderer must agree byte for
// byte on the same draw operations. Vulkan is optional: without an ICD the
// whole file reports skipped.

import { assert, test } from 'test:runner'
import { fill, renderer_of } from '../src/server/render_ops.js'
import { drawable_image } from '../src/server/drawables.js'
import { compose } from '../src/backend/compositor.js'
import { expect_parity, pair, parity, read_rect, upload_rgba, vulkan, window_of } from './vk-parity-helpers.js'

if (vulkan !== null) {
  await test('uploads at a sub-rectangle offset agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 6, 4, 0x600066)
      const image = drawable_image(state[side], target)
      fill(state[side], target, { x: 0, y: 0, width: 6, height: 4 }, 0x00102030, 'src')
      renderer_of(state[side]).queue({
        kind: 'upload',
        image,
        x: 2,
        y: 1,
        width: 2,
        height: 2,
        stride: 8,
        bytes: new Uint8Array([1, 2, 3, 0xff, 4, 5, 6, 0xff, 7, 8, 9, 0xff, 10, 11, 12, 0xff]),
      })
      return image
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('offset upload', state, { soft: targets.soft, vk: targets.vk }, 6, 4)
  })

  await test('sub-rectangle readback agrees', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 6, 4, 0x600067)
      const renderer = renderer_of(state[side])
      const image = drawable_image(state[side], target)
      const bytes = new Uint8Array(6 * 4 * 4)
      for (let index = 0; index < 6 * 4; index++) {
        bytes[index * 4] = index
        bytes[index * 4 + 1] = index * 2
        bytes[index * 4 + 2] = 255 - index
        bytes[index * 4 + 3] = 0xff
      }
      renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: 6, height: 4, stride: 24, bytes })
      return image
    }
    const images = { soft: build('soft'), vk: build('vk') }
    const soft = await read_rect(state.soft, images.soft, 3, 2, 2, 1)
    const vk = await read_rect(state.vk, images.vk, 3, 2, 2, 1)
    expect_parity('sub readback', soft, vk, 3)
  })

  await test('uploads with a row stride agree', async () => {
    const state = pair()
    const windows = { soft: window_of(state.soft, 4, 3), vk: window_of(state.vk, 4, 3) }
    const stride = 4 * 4 + 8
    const bytes = new Uint8Array(stride * 3)
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 4; x++) {
        const offset = y * stride + x * 4
        bytes[offset] = x * 40
        bytes[offset + 1] = y * 60
        bytes[offset + 2] = 7
        bytes[offset + 3] = 0xff
      }
    }
    const uploads = { soft: drawable_image(state.soft, windows.soft), vk: drawable_image(state.vk, windows.vk) }
    for (const side of ['soft', 'vk']) {
      renderer_of(state[side]).queue({
        kind: 'upload',
        image: uploads[side],
        x: 0,
        y: 0,
        width: 4,
        height: 3,
        stride,
        bytes,
      })
    }
    await parity('upload stride', state, { soft: uploads.soft, vk: uploads.vk }, 4, 3)
  })

  await test('window composite agrees', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const root = state_side.resources.get(state_side.screen.root)
      root.attributes.backgroundPixel = 0x00112233
      const child = {
        type: 'window',
        id: 0x600010,
        width: 4,
        height: 3,
        depth: 24,
        visual: 0x21,
        parent: root.id,
        mapped: true,
        class: 1,
        x: 1,
        y: 1,
        borderWidth: 1,
        children: [],
        attributes: { backgroundPixel: 0x00445566, borderPixel: 0x00aabbcc },
      }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      const content = drawable_image(state_side, child)
      const bytes = new Uint8Array(4 * 3 * 4)
      for (let index = 0; index < 4 * 3; index++) {
        bytes[index * 4] = 0x10 + index
        bytes[index * 4 + 1] = 0x20 + index
        bytes[index * 4 + 2] = 0x30 + index
        bytes[index * 4 + 3] = 0xff
      }
      upload_rgba(state_side, content, 4, 3, bytes)
      assert.equal(compose(state_side), true, 'compose accepts the backend')
    }
    build('soft')
    build('vk')
    await parity('window composite', state, {
      soft: state.soft.backend.scanoutImage,
      vk: state.vk.backend.scanoutImage,
    })
  })

  await test('clearing to a translucent background colour agrees', async () => {
    const state = pair()
    const build = (side) => {
      const root = state[side].resources.get(state[side].screen.root)
      root.attributes.backgroundPixel = 0x80204060
      compose(state[side])
    }
    build('soft')
    build('vk')
    await parity('translucent clear', state, {
      soft: state.soft.backend.scanoutImage,
      vk: state.vk.backend.scanoutImage,
    })
  })

  await test('a tiled window border agrees', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const root = state_side.resources.get(state_side.screen.root)
      const border = { type: 'pixmap', id: 0x700071, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
      state_side.resources.set(border.id, border)
      upload_rgba(
        state_side,
        drawable_image(state_side, border),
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
      const child = {
        type: 'window',
        id: 0x600071,
        width: 3,
        height: 2,
        depth: 24,
        visual: 0x21,
        parent: root.id,
        mapped: true,
        class: 1,
        x: 1,
        y: 1,
        borderWidth: 2,
        children: [],
        attributes: { backgroundPixel: 0x00336699, borderPixel: 0, borderPixmap: border.id },
      }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      upload_rgba(
        state_side,
        drawable_image(state_side, child),
        3,
        2,
        new Uint8Array([
          0x11,
          0x22,
          0x33,
          0xff,
          0x44,
          0x55,
          0x66,
          0xff,
          0x77,
          0x88,
          0x99,
          0xff,
          0xaa,
          0xbb,
          0xcc,
          0xff,
          0xdd,
          0xee,
          0xff,
          0xff,
          0x12,
          0x34,
          0x56,
          0xff,
        ]),
      )
      compose(state_side)
    }
    build('soft')
    build('vk')
    await parity('tiled border', state, { soft: state.soft.backend.scanoutImage, vk: state.vk.backend.scanoutImage })
  })

  await test('translucent depth-32 window content composites agree', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const root = state_side.resources.get(state_side.screen.root)
      root.attributes.backgroundPixel = 0x00204060
      const child = {
        type: 'window',
        id: 0x600070,
        width: 4,
        height: 2,
        depth: 32,
        visual: 0x21,
        parent: root.id,
        mapped: true,
        class: 1,
        x: 1,
        y: 1,
        borderWidth: 0,
        children: [],
        attributes: { backgroundPixel: 0, borderPixel: 0 },
      }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      const bytes = new Uint8Array([
        0x10,
        0x20,
        0x30,
        0x40,
        0x20,
        0x10,
        0x30,
        0x80,
        0x0a,
        0x0b,
        0x0c,
        0xc0,
        0x10,
        0x20,
        0x30,
        0xff,
        0x08,
        0x08,
        0x08,
        0x20,
        0x04,
        0x04,
        0x04,
        0x10,
        0x30,
        0x20,
        0x10,
        0x60,
        0x20,
        0x20,
        0x20,
        0x80,
      ])
      upload_rgba(state_side, drawable_image(state_side, child), 4, 2, bytes)
      compose(state_side)
    }
    build('soft')
    build('vk')
    await parity('translucent composite', state, {
      soft: state.soft.backend.scanoutImage,
      vk: state.vk.backend.scanoutImage,
    })
  })
}
