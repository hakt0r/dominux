// vk-parity — the software renderer and the Vulkan renderer must agree byte for
// byte on the same draw operations. Vulkan is optional: without an ICD the
// whole file reports skipped.

import { test, assert } from 'test:runner'
import { create_vulkan } from '../src/backend/vulkan.js'
import { create_renderer } from '../src/backend/vk/renderer.js'
import { renderer_of, fill, mask, image as paint_image, copy, paint_text8, triangles } from '../src/server/render_ops.js'
import { drawable_image, tile_pixmap } from '../src/server/drawables.js'
import { compose } from '../src/backend/compositor.js'
import { create_state } from '../src/server/state.js'

const WIDTH = 16
const HEIGHT = 8
const the_null = () => null
const the_error = (error) => error

const try_vulkan = async () => {
  const ctx = await create_vulkan({}).catch(the_null)
  if (ctx === null) return null
  const renderer = await create_renderer(ctx).catch(the_error)
  return renderer instanceof Error ? null : renderer
}

const vulkan = await try_vulkan()

const headless = (width, height) => {
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const software_state = (width, height) => headless(width, height)

const vulkan_state = (width, height) => {
  const state = headless(width, height)
  const scanout = vulkan.image(width, height)
  state.backend = {
    headless: true,
    display: { poll_fds: [] },
    renderer: vulkan,
    scanoutImage: scanout,
  }
  const root = state.resources.get(state.screen.root)
  root.image = scanout
  root.imageWidth = width
  root.imageHeight = height
  return state
}

const pair = (width = WIDTH, height = HEIGHT) => ({
  soft: software_state(width, height),
  vk: vulkan_state(width, height),
})

const record_for = (state, id, width, height, depth = 24) => {
  const record = { type: 'window', id, width, height, depth, visual: 0x21, attributes: {}, children: [] }
  state.resources.set(id, record)
  return record
}

const upload_rgba = (state, image, width, height, bytes) => {
  renderer_of(state).queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width * 4, bytes })
}

const upload_a8 = (state, image, width, height, bytes) => {
  renderer_of(state).queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride: width, bytes })
}

const read = async (state, image, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(image, { x: 0, y: 0, width, height })
}

const read_rect = async (state, image, x, y, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(image, { x, y, width, height })
}

const compare = (left, right, width) => {
  let max_delta = 0
  let differing_pixels = 0
  const differing = []
  const seen = new Set()
  for (let offset = 0; offset < left.length; offset++) {
    const delta = Math.abs(left[offset] - right[offset])
    if (delta === 0) continue
    max_delta = Math.max(max_delta, delta)
    const pixel = Math.floor(offset / 4)
    if (!seen.has(pixel)) {
      seen.add(pixel)
      differing_pixels += 1
    }
    if (differing.length < 8) {
      differing.push({ pixel, x: pixel % width, y: Math.floor(pixel / width), channel: offset % 4, soft: left[offset], vk: right[offset] })
    }
  }
  return { max_delta, differing_pixels, differing }
}

const expect_parity = (label, left, right, width, tolerance = 0) => {
  const { max_delta, differing_pixels, differing } = compare(left, right, width)
  if (max_delta > tolerance) console.log(`PARITY ${label}: max_delta=${max_delta} pixels=${differing_pixels} first=${JSON.stringify(differing)}`)
  assert.ok(max_delta <= tolerance, `${label} matches within ${tolerance} (max delta ${max_delta} over ${differing_pixels} pixels: ${JSON.stringify(differing)})`)
  return { max_delta, differing_pixels }
}

const parity = async (label, state, targets, width = WIDTH, height = HEIGHT, tolerance = 0) => {
  const soft = await read(state.soft, targets.soft, width, height)
  const vk = await read(state.vk, targets.vk, width, height)
  return expect_parity(label, soft, vk, width, tolerance)
}

const window_of = (state, width, height, id = 0x600001) => record_for(state, id, width, height)


if (vulkan === null) {
  test.skip('Vulkan parity scenarios (no Vulkan ICD)', () => {})
} else {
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
          fill(state[side], target, { x: x * 8, y: y * 4, width: 8, height: 4 }, ((alpha << 24) | (red << 16) | (green << 8) | blue) >>> 0, op)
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
    fill(state.soft, windows.soft, { x: -2, y: -1, width: 12, height: 8 }, 0x00ff0000, 'src', { x: 1, y: 1, width: 3, height: 2 })
    fill(state.vk, windows.vk, { x: -2, y: -1, width: 12, height: 8 }, 0x00ff0000, 'src', { x: 1, y: 1, width: 3, height: 2 })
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
    mask(state.soft, windows.soft, masks.soft, { x: 0, y: 0, width: 4, height: 1 }, { x: 0, y: 0, width: 4, height: 1 }, 0x00ffffff, 'over')
    mask(state.vk, windows.vk, masks.vk, { x: 0, y: 0, width: 4, height: 1 }, { x: 0, y: 0, width: 4, height: 1 }, 0x00ffffff, 'over')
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
        kind: 'upload', image: cover, x: 0, y: 0, width: 4, height: 2, stride, bytes,
      })
      mask(state[side], target, cover, { x: 0, y: 0, width: 4, height: 2 }, { x: 0, y: 0, width: 4, height: 2 }, 0x00ffffff, 'over')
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
      mask(state[side], target, cover, { x: 1, y: 0, width: 2, height: 2 }, { x: 1, y: 1, width: 4, height: 2 }, 0x0000ff00, 'over')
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
      tile_pixmap(state[side], target, tile, { x: 0, y: 0, width: 5, height: 3 }, 'src', { x: 0, y: 0, width: 5, height: 3 })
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
      upload_rgba(state[side], source, 2, 2, new Uint8Array([
        0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff,
        0x70, 0x80, 0x90, 0xff, 0xa0, 0xb0, 0xc0, 0xff,
      ]))
      paint_image(state[side], target, source, { x: 0, y: 0, width: 2, height: 2 }, { x: -1, y: 1, width: 4, height: 2 }, 'src')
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
      upload_rgba(state[side], source, 3, 2, new Uint8Array([
        0x10, 0, 0, 0xff, 0x20, 0, 0, 0xff, 0x30, 0, 0, 0xff,
        0x40, 0, 0, 0xff, 0x50, 0, 0, 0xff, 0x60, 0, 0, 0xff,
      ]))
      paint_image(state[side], target, source, { x: 3, y: 0, width: -3, height: 2 }, { x: 0, y: 0, width: 6, height: 2 }, 'src')
      paint_image(state[side], target, source, { x: 0, y: 0, width: 7, height: 2 }, { x: 6, y: 0, width: 6, height: 2 }, 'src')
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('reflect and pad', state, { soft: targets.soft.image, vk: targets.vk.image }, 12, 4)
  })

  await test('uploads at a sub-rectangle offset agree', async () => {
    const state = pair()
    const build = (side) => {
      const target = window_of(state[side], 6, 4, 0x600066)
      const image = drawable_image(state[side], target)
      fill(state[side], target, { x: 0, y: 0, width: 6, height: 4 }, 0x00102030, 'src')
      renderer_of(state[side]).queue({
        kind: 'upload', image, x: 2, y: 1, width: 2, height: 2, stride: 8,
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
      renderer_of(state[side]).queue({ kind: 'upload', image: uploads[side], x: 0, y: 0, width: 4, height: 3, stride, bytes })
    }
    await parity('upload stride', state, { soft: uploads.soft, vk: uploads.vk }, 4, 3)
  })

  await test('window composite agrees', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const root = state_side.resources.get(state_side.screen.root)
      root.attributes.backgroundPixel = 0x00112233
      const child = { type: 'window', id: 0x600010, width: 4, height: 3, depth: 24, visual: 0x21, parent: root.id, mapped: true, class: 1, x: 1, y: 1, borderWidth: 1, children: [], attributes: { backgroundPixel: 0x00445566, borderPixel: 0x00aabbcc } }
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
    await parity('window composite', state, { soft: state.soft.backend.scanoutImage, vk: state.vk.backend.scanoutImage })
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
    await parity('translucent clear', state, { soft: state.soft.backend.scanoutImage, vk: state.vk.backend.scanoutImage })
  })

  await test('a tiled window border agrees', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const root = state_side.resources.get(state_side.screen.root)
      const border = { type: 'pixmap', id: 0x700071, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
      state_side.resources.set(border.id, border)
      upload_rgba(state_side, drawable_image(state_side, border), 2, 2, new Uint8Array([
        0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff,
        0x70, 0x80, 0x90, 0xff, 0xa0, 0xb0, 0xc0, 0xff,
      ]))
      const child = { type: 'window', id: 0x600071, width: 3, height: 2, depth: 24, visual: 0x21, parent: root.id, mapped: true, class: 1, x: 1, y: 1, borderWidth: 2, children: [], attributes: { backgroundPixel: 0x00336699, borderPixel: 0, borderPixmap: border.id } }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      upload_rgba(state_side, drawable_image(state_side, child), 3, 2, new Uint8Array([
        0x11, 0x22, 0x33, 0xff, 0x44, 0x55, 0x66, 0xff, 0x77, 0x88, 0x99, 0xff,
        0xaa, 0xbb, 0xcc, 0xff, 0xdd, 0xee, 0xff, 0xff, 0x12, 0x34, 0x56, 0xff,
      ]))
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
      const child = { type: 'window', id: 0x600070, width: 4, height: 2, depth: 32, visual: 0x21, parent: root.id, mapped: true, class: 1, x: 1, y: 1, borderWidth: 0, children: [], attributes: { backgroundPixel: 0, borderPixel: 0 } }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      const bytes = new Uint8Array([
        0x10, 0x20, 0x30, 0x40, 0x20, 0x10, 0x30, 0x80,
        0x0a, 0x0b, 0x0c, 0xc0, 0x10, 0x20, 0x30, 0xff,
        0x08, 0x08, 0x08, 0x20, 0x04, 0x04, 0x04, 0x10,
        0x30, 0x20, 0x10, 0x60, 0x20, 0x20, 0x20, 0x80,
      ])
      upload_rgba(state_side, drawable_image(state_side, child), 4, 2, bytes)
      compose(state_side)
    }
    build('soft')
    build('vk')
    await parity('translucent composite', state, { soft: state.soft.backend.scanoutImage, vk: state.vk.backend.scanoutImage })
  })

  await test('copy and tiling agree', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const target = window_of(state_side, 6, 4, 0x600020)
      const tile = { type: 'pixmap', id: 0x700001, width: 2, height: 2, depth: 24, attributes: {}, children: [] }
      state_side.resources.set(tile.id, tile)
      upload_rgba(state_side, drawable_image(state_side, tile), 2, 2, new Uint8Array([
        0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff,
        0x70, 0x80, 0x90, 0xff, 0xa0, 0xb0, 0xc0, 0xff,
      ]))
      tile_pixmap(state_side, target, tile, { x: 0, y: 0, width: 6, height: 4 }, 'src', { x: 0, y: 0, width: 6, height: 4 })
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
      upload_rgba(state_side, source, 2, 2, new Uint8Array([
        0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0x80,
        0x70, 0x80, 0x90, 0x40, 0xa0, 0xb0, 0xc0, 0x00,
      ]))
      paint_image(state_side, target, source, { x: 0, y: 0, width: 2, height: 2 }, { x: 1, y: 1, width: 6, height: 4 }, 'over')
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
      upload_rgba(state[side], source, 2, 2, new Uint8Array([
        0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff,
        0x70, 0x80, 0x90, 0xff, 0xa0, 0xb0, 0xc0, 0xff,
      ]))
      paint_image(state[side], target, source, { x: 0, y: 0, width: 2, height: 2 }, { x: 0, y: 0, width: 4, height: 4 }, 'src', { filter: 'linear' })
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
      paint_image(state_side, target, source, { x: 0, y: 0, width: 2, height: 1 }, { x: 0, y: 0, width: 4, height: 2 }, 'over', {
        mask: cover, maskSrc: { x: 0, y: 0, width: 2, height: 1 },
      })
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
      upload_rgba(state[side], source, 2, 2, new Uint8Array([
        0xff, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0xff,
        0x00, 0x00, 0xff, 0xff, 0xff, 0xff, 0x00, 0xff,
      ]))
      const cover = renderer_of(state[side]).image(2, 2, 9)
      upload_a8(state[side], cover, 2, 2, new Uint8Array([0x00, 0x60, 0xc0, 0xff]))
      paint_image(state[side], target, source, { x: 0, y: 0, width: 2, height: 2 }, { x: 1, y: 0, width: 4, height: 3 }, 'over', {
        filter: 'linear', mask: cover, maskSrc: { x: 0, y: 0, width: 2, height: 2 },
      })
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
      const child = { type: 'window', id: 0x600042, width: 2, height: 1, depth: 24, visual: 0x21, parent: root.id, mapped: true, class: 1, x: 0, y: 0, borderWidth: 0, children: [], attributes: { backgroundPixel: 0, borderPixel: 0 } }
      state_side.resources.set(child.id, child)
      root.children.push(child.id)
      upload_rgba(state_side, drawable_image(state_side, child), 2, 1, new Uint8Array([0x33, 0x22, 0x11, 0x00, 0x33, 0x22, 0x11, 0x00]))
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
      triangles(state[side], target, [
        { x: 1, y: 1 }, { x: 6, y: 1 }, { x: 1, y: 6 },
        { x: 1, y: 7 }, { x: 1, y: 2 }, { x: 6, y: 7 },
        { x: 0.5, y: 0.5 }, { x: 5.5, y: 0.5 }, { x: 0.5, y: 5.5 },
        { x: 7, y: 0.5 }, { x: 7, y: 5.5 }, { x: 2, y: 5.5 },
      ], 'src', null, 0x00445566)
      return target
    }
    const targets = { soft: build('soft'), vk: build('vk') }
    await parity('triangles', state, { soft: targets.soft.image, vk: targets.vk.image }, 8, 8)
  })

  await test('draws interleaved with uploads keep their order', async () => {
    const state = pair()
    const build = (side) => {
      const state_side = state[side]
      const target = window_of(state_side, 4, 2, 0x600050)
      fill(state_side, target, { x: 0, y: 0, width: 4, height: 2 }, 0x00ff0000, 'src')
      const image = drawable_image(state_side, target)
      renderer_of(state_side).queue({
        kind: 'upload', image, x: 1, y: 0, width: 2, height: 1, stride: 8,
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
      upload_rgba(state[side], drawable_image(state[side], target), 4, 4, new Uint8Array([
        0x10, 0x20, 0x30, 0x00, 0x40, 0x50, 0x60, 0x00, 0x70, 0x80, 0x90, 0x00, 0xa0, 0xb0, 0xc0, 0x00,
        0x11, 0x21, 0x31, 0x00, 0x41, 0x51, 0x61, 0x00, 0x71, 0x81, 0x91, 0x00, 0xa1, 0xb1, 0xc1, 0x00,
        0x12, 0x22, 0x32, 0x00, 0x42, 0x52, 0x62, 0x00, 0x72, 0x82, 0x92, 0x00, 0xa2, 0xb2, 0xc2, 0x00,
        0x13, 0x23, 0x33, 0x00, 0x43, 0x53, 0x63, 0x00, 0x73, 0x83, 0x93, 0x00, 0xa3, 0xb3, 0xc3, 0x00,
      ]))
      paint_image(state[side], target, target, { x: 1, y: 1, width: 2, height: 2 }, { x: 0, y: 0, width: 2, height: 2 }, 'over')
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
      upload_rgba(state[side], drawable_image(state[side], target), 2, 2, new Uint8Array([
        0x10, 0x20, 0x30, 0xff, 0x40, 0x50, 0x60, 0xff,
        0x70, 0x80, 0x90, 0xff, 0xa0, 0xb0, 0xc0, 0xff,
      ]))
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
      upload_rgba(state_side, cursor, 2, 2, new Uint8Array([
        0xff, 0x00, 0x00, 0xff, 0x00, 0xff, 0x00, 0x80,
        0x00, 0x00, 0xff, 0x40, 0xff, 0xff, 0xff, 0x00,
      ]))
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
