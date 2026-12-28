// vk-parity — the software renderer and the Vulkan renderer must agree byte for
// byte on the same draw operations. Vulkan is optional: without an ICD the
// whole file reports skipped.

import { test } from 'test:runner'
import { copy, image as paint_image, mask, renderer_of, triangles } from '../src/server/render_ops.js'
import { drawable_image, tile_pixmap } from '../src/server/drawables.js'
import { compose } from '../src/backend/compositor.js'
import { pair, parity, upload_a8, upload_rgba, vulkan, window_of } from './vk-parity-helpers.js'

if (vulkan !== null) {
  await test('copy and tiling agree', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const target = window_of(state_side, 6, 4, 0x600020)
      const tile = { type: 'pixmap', id: 0x700001, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
      state_side.resources.set(tile.id, tile)
      upload_rgba(
        state_side,
        drawable_image(state_side, tile),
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
      tile_pixmap(state_side, target, tile, { x: 0, y: 0, width: 6, height: 4 }, 'src', {
        x: 0,
        y: 0,
        width: 6,
        height: 4,
      })
      copy(state_side, target, target, { x: 0, y: 0, width: 3, height: 2 }, { x: 3, y: 2, width: 3, height: 2 })
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('copy and tile', state, { soft: targets.soft.image, vk: targets.vk.image }, 6, 4)
  })

  await test('scaled image blits agree', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const target = window_of(state_side, 8, 6, 0x600040)
      const source = renderer_of(state_side).image(2, 2)
      upload_rgba(
        state_side,
        source,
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
          0x80,
          0x70,
          0x80,
          0x90,
          0x40,
          0xa0,
          0xb0,
          0xc0,
          0x00,
        ]),
      )
      paint_image(
        state_side,
        target,
        source,
        { x: 0, y: 0, width: 2, height: 2 },
        { x: 1, y: 1, width: 6, height: 4 },
        'over',
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('scaled image', state, { soft: targets.soft.image, vk: targets.vk.image }, 8, 6)
  })

  await test('linear-filtered images agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 4, 4, 0x600080)
      const source = renderer_of(state[side]).image(2, 2)
      upload_rgba(
        state[side],
        source,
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
      paint_image(
        state[side],
        target,
        source,
        { x: 0, y: 0, width: 2, height: 2 },
        { x: 0, y: 0, width: 4, height: 4 },
        'src',
        { filter: 'linear' },
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('linear filter', state, { soft: targets.soft.image, vk: targets.vk.image }, 4, 4)
  })

  await test('masked images agree', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const target = window_of(state_side, 4, 2, 0x600041)
      const source = renderer_of(state_side).image(2, 1)
      upload_rgba(state_side, source, 2, 1, new Uint8Array([0xff, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0xff]))
      const cover = renderer_of(state_side).image(2, 1, 9)
      upload_a8(state_side, cover, 2, 1, new Uint8Array([0xff, 0x40]))
      paint_image(
        state_side,
        target,
        source,
        { x: 0, y: 0, width: 2, height: 1 },
        { x: 0, y: 0, width: 4, height: 2 },
        'over',
        {
          mask: cover,
          maskSrc: { x: 0, y: 0, width: 2, height: 1 },
        },
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('masked image', state, { soft: targets.soft.image, vk: targets.vk.image }, 4, 2)
  })

  await test('linear-filtered masks agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 6, 3, 0x600081)
      const source = renderer_of(state[side]).image(2, 2)
      upload_rgba(
        state[side],
        source,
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
          0xff,
          0x00,
          0x00,
          0xff,
          0xff,
          0xff,
          0xff,
          0x00,
          0xff,
        ]),
      )
      const cover = renderer_of(state[side]).image(2, 2, 9)
      upload_a8(state[side], cover, 2, 2, new Uint8Array([0x00, 0x60, 0xc0, 0xff]))
      paint_image(
        state[side],
        target,
        source,
        { x: 0, y: 0, width: 2, height: 2 },
        { x: 1, y: 0, width: 4, height: 3 },
        'over',
        {
          filter: 'linear',
          mask: cover,
          maskSrc: { x: 0, y: 0, width: 2, height: 2 },
        },
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    // Bilinear filter weights have implementation-defined precision; a coverage
    // value that lands on a half step can round either way on the GPU.
    await parity('linear mask', state, { soft: targets.soft.image, vk: targets.vk.image }, 6, 3, 1)
  })

  await test('depth-24 window content is opaque regardless of alpha', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const root = state_side.resources.get(state_side.screen.root)
      root.attributes.backgroundPixel = 0x00ffffff
      const child = {
        type: 'window',
        id: 0x600042,
        width: 2,
        height: 1,
        depth: 24,
        visual: 0x21,
        parent: root.id,
        mapped: true,
        class: 1,
        x: 0,
        y: 0,
        borderWidth: 0,
        children: [],
        attributes: { backgroundPixel: 0, borderPixel: 0 },
      }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      upload_rgba(
        state_side,
        drawable_image(state_side, child),
        2,
        1,
        new Uint8Array([0x33, 0x22, 0x11, 0x00, 0x33, 0x22, 0x11, 0x00]),
      )
      compose(state_side)
    }
    build('soft')
    build('vk')
    await parity('xrgb window', state, { soft: state.soft.backend.scanoutImage, vk: state.vk.backend.scanoutImage })
  })

  await test('triangles agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 8, 8, 0x600043)
      triangles(
        state[side],
        target,
        [
          { x: 1, y: 1 },
          { x: 6, y: 1 },
          { x: 1, y: 6 },
          { x: 1, y: 7 },
          { x: 1, y: 2 },
          { x: 6, y: 7 },
          { x: 0.5, y: 0.5 },
          { x: 5.5, y: 0.5 },
          { x: 0.5, y: 5.5 },
          { x: 7, y: 0.5 },
          { x: 7, y: 5.5 },
          { x: 2, y: 5.5 },
        ],
        'src',
        null,
        0x00445566,
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('triangles', state, { soft: targets.soft.image, vk: targets.vk.image }, 8, 8)
  })
}
