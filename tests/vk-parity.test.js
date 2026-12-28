// vk-parity — the software renderer and the Vulkan renderer must agree byte for
// byte on the same draw operations. Vulkan is optional: without an ICD the
// whole file reports skipped.

import { test } from 'test:runner'
import { fill, image as paint_image, mask, renderer_of } from '../src/server/render_ops.js'
import { drawable_image, tile_pixmap } from '../src/server/drawables.js'
import { pair, parity, upload_a8, upload_rgba, vulkan, window_of } from './vk-parity-helpers.js'

if (vulkan === null) {
  test.skip('Vulkan parity scenarios (no Vulkan ICD)', () => {})
}
if (vulkan !== null) {
  await test('solid fills agree', async () => {
    const state = pair()
    const windows = { soft: window_of(state.soft, 8, 4), vk: window_of(state.vk, 8, 4) }
    fill(state.soft, windows.soft, { x: 1, y: 1, width: 5, height: 2 }, 0x00112233, 'src')
    fill(state.vk, windows.vk, { x: 1, y: 1, width: 5, height: 2 }, 0x00112233, 'src')
    await parity('solid fill', state, { soft: windows.soft.image, vk: windows.vk.image })
  })

  await test('translucent fills agree', async () => {
    const state = pair()
    const windows = { soft: window_of(state.soft, 8, 4), vk: window_of(state.vk, 8, 4) }
    fill(state.soft, windows.soft, { x: 0, y: 0, width: 8, height: 4 }, 0x00112233, 'src')
    fill(state.vk, windows.vk, { x: 0, y: 0, width: 8, height: 4 }, 0x00112233, 'src')
    fill(state.soft, windows.soft, { x: 0, y: 0, width: 8, height: 4 }, 0x80ff0000, 'over')
    fill(state.vk, windows.vk, { x: 0, y: 0, width: 8, height: 4 }, 0x80ff0000, 'over')
    await parity('translucent fill', state, { soft: windows.soft.image, vk: windows.vk.image }, 8, 4)
  })

  await test('alpha blends agree across colours and pict ops', async () => {
    const state = pair(64, 32)
    const ops = ['over', 'over_reverse', 'in', 'in_reverse', 'out', 'out_reverse', 'atop', 'atop_reverse', 'xor', 'add']
    const build = (side) => {
      const target = window_of(state[side], 64, 32, 0x600060)
      let seed = 1
      const next = () => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return seed
      }
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          const op = ops[(x + y) % ops.length]
          const dst = (0x40 + (next() % 0x80)) * 0x01010101 | 0xff000000
          fill(state[side], target, { x: x * 8, y: y * 4, width: 8, height: 4 }, dst >>> 0, 'src')
          const alpha = (next() % 0xff) + 1
          const red = next() % 0xff
          const green = next() % 0xff
          const blue = next() % 0xff
          fill(
            state[side],
            target,
            { x: x * 8, y: y * 4, width: 8, height: 4 },
            ((alpha << 24) | (red << 16) | (green << 8) | blue) >>> 0,
            op,
          )
        }
      }
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    // Fixed-function blending precision is implementation-defined: lavapipe
    // quantises the fragment to UNORM before blending, so a translucent blend
    // can land one step either side of the float reference. Every other case in
    // this file is byte-exact.
    await parity('blend matrix', state, { soft: targets.soft.image, vk: targets.vk.image }, 64, 32, 1)
  })

  await test('clipped fills agree', async () => {
    const state = pair()
    const windows = { soft: window_of(state.soft, 8, 4), vk: window_of(state.vk, 8, 4) }
    fill(state.soft, windows.soft, { x: -2, y: -1, width: 12, height: 8 }, 0x00ff0000, 'src', {
      x: 1,
      y: 1,
      width: 3,
      height: 2,
    })
    fill(state.vk, windows.vk, { x: -2, y: -1, width: 12, height: 8 }, 0x00ff0000, 'src', {
      x: 1,
      y: 1,
      width: 3,
      height: 2,
    })
    await parity('clipped fill', state, { soft: windows.soft.image, vk: windows.vk.image }, 8, 4)
  })

  await test('A8 masks agree', async () => {
    const state = pair()
    const windows = { soft: window_of(state.soft, 4, 1), vk: window_of(state.vk, 4, 1) }
    const masks = {
      soft: renderer_of(state.soft).image(4, 1, 9),
      vk: renderer_of(state.vk).image(4, 1, 9),
    }
    upload_a8(state.soft, masks.soft, 4, 1, new Uint8Array([0xff, 0x80, 0x40, 0x00]))
    upload_a8(state.vk, masks.vk, 4, 1, new Uint8Array([0xff, 0x80, 0x40, 0x00]))
    mask(
      state.soft,
      windows.soft,
      masks.soft,
      { x: 0, y: 0, width: 4, height: 1 },
      { x: 0, y: 0, width: 4, height: 1 },
      0x00ffffff,
      'over',
    )
    mask(
      state.vk,
      windows.vk,
      masks.vk,
      { x: 0, y: 0, width: 4, height: 1 },
      { x: 0, y: 0, width: 4, height: 1 },
      0x00ffffff,
      'over',
    )
    await parity('A8 mask', state, { soft: windows.soft.image, vk: windows.vk.image }, 4, 1)
  })

  await test('A8 masks uploaded with a padded stride agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 4, 2, 0x600061)
      const cover = renderer_of(state[side]).image(4, 2, 9)
      const stride = 4 + 3
      const bytes = new Uint8Array(stride * 2)
      bytes.set([0xff, 0x80, 0x40, 0x00], 0)
      bytes.set([0x00, 0x20, 0x60, 0xc0], stride)
      renderer_of(state[side]).queue({
        kind: 'upload',
        image: cover,
        x: 0,
        y: 0,
        width: 4,
        height: 2,
        stride,
        bytes,
      })
      mask(
        state[side],
        target,
        cover,
        { x: 0, y: 0, width: 4, height: 2 },
        { x: 0, y: 0, width: 4, height: 2 },
        0x00ffffff,
        'over',
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('A8 padded mask', state, { soft: targets.soft.image, vk: targets.vk.image }, 4, 2)
  })

  await test('scaled masks with an offset source rect agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 6, 3, 0x600062)
      const cover = renderer_of(state[side]).image(4, 2, 9)
      upload_a8(state[side], cover, 4, 2, new Uint8Array([0x10, 0x40, 0x80, 0xc0, 0xff, 0x80, 0x40, 0x00]))
      mask(
        state[side],
        target,
        cover,
        { x: 1, y: 0, width: 2, height: 2 },
        { x: 1, y: 1, width: 4, height: 2 },
        0x0000ff00,
        'over',
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('scaled mask', state, { soft: targets.soft.image, vk: targets.vk.image }, 6, 3)
  })

  await test('a 1x1 tile stretches across its rectangle', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 5, 3, 0x600063)
      const tile = { type: 'pixmap', id: 0x700063, width: 1, height: 1, depth: 24, attributes: {}, children: [] }
      state[side].resources.set(tile.id, tile)
      upload_rgba(state[side], drawable_image(state[side], tile), 1, 1, new Uint8Array([0x11, 0x22, 0x33, 0xff]))
      tile_pixmap(state[side], target, tile, { x: 0, y: 0, width: 5, height: 3 }, 'src', {
        x: 0,
        y: 0,
        width: 5,
        height: 3,
      })
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('1x1 tile', state, { soft: targets.soft.image, vk: targets.vk.image }, 5, 3)
  })

  await test('an image partly outside the target agrees', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 4, 2, 0x600064)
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
      paint_image(state[side], target, source, { x: 0, y: 0, width: 2, height: 2 }, {
        x: -1,
        y: 1,
        width: 4,
        height: 2,
      }, 'src')
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('offscreen image', state, { soft: targets.soft.image, vk: targets.vk.image }, 4, 2)
  })

  await test('reflected and padded source rectangles agree', async () => {
    const state = pair(12, 4)
    const build = (side) => {
      const target = window_of(state[side], 12, 4, 0x600065)
      const source = renderer_of(state[side]).image(3, 2)
      upload_rgba(
        state[side],
        source,
        3,
        2,
        new Uint8Array([
          0x10,
          0,
          0,
          0xff,
          0x20,
          0,
          0,
          0xff,
          0x30,
          0,
          0,
          0xff,
          0x40,
          0,
          0,
          0xff,
          0x50,
          0,
          0,
          0xff,
          0x60,
          0,
          0,
          0xff,
        ]),
      )
      paint_image(state[side], target, source, { x: 3, y: 0, width: -3, height: 2 }, {
        x: 0,
        y: 0,
        width: 6,
        height: 2,
      }, 'src')
      paint_image(
        state[side],
        target,
        source,
        { x: 0, y: 0, width: 7, height: 2 },
        { x: 6, y: 0, width: 6, height: 2 },
        'src',
      )
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('reflect and pad', state, { soft: targets.soft.image, vk: targets.vk.image }, 12, 4)
  })
}
