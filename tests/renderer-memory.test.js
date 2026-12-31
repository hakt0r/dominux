// renderer-memory — images a closed window or a freed source owned are released,
// and freed images stay readable for the frame that still references them.

import { assert, test } from 'test:runner'
import { compose_and_present } from '../src/backend/compositor.js'
import { flush_renderer } from '../src/backend/vk/submit.js'
import { destroy_image_record } from '../src/backend/vkimage.js'
import { dispose_scanout_targets } from '../src/backend/scanout-targets.js'
import { install_software } from '../src/backend/vk/software.js'
import { drawable_destroy, drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { attach } from '../src/server/present-source.js'
import { create_state } from '../src/server/state.js'

const headless_state = (width = 8, height = 8) => {
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  const renderer = install_software(state)
  return { state, renderer }
}

const attach_window = (state, id, width, height) => {
  const record = {
    type: 'window',
    id,
    width,
    height,
    depth: 24,
    visual: 0x21,
    parent: state.screen.root,
    mapped: true,
    class: 1,
    x: 0,
    y: 0,
    borderWidth: 0,
    children: [],
    painted: true,
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const attach_pixmap = (state, id, image) => {
  const record = { type: 'pixmap', id, width: image.width, height: image.height, depth: 24, image }
  state.resources.set(id, record)
  return record
}

await test('a destroyed drawable releases its image on the next flush', async () => {
  const { state, renderer } = headless_state()
  const record = attach_window(state, 0x600001, 4, 4)
  const image = drawable_image(state, record)
  assert.equal(renderer.images.has(image), true, 'the image is tracked while the window lives')
  drawable_destroy(state, record)
  assert.equal(record.image, null, 'the drawable forgets the image immediately')
  await renderer.flush({ wait: true })
  assert.equal(renderer.images.has(image), false, 'the renderer drops the freed image')
  assert.equal(image.pixels, null, 'the pixel buffer is released')
})

await test('an image still referenced by a queued op is freed after the frame applies it', async () => {
  const { state, renderer } = headless_state()
  const record = attach_window(state, 0x600002, 2, 1)
  const source = drawable_image(state, record)
  source.pixels.set([0x11, 0x22, 0x33, 0xff, 0x44, 0x55, 0x66, 0xff])
  const target = renderer.image(2, 1)
  const box = { x: 0, y: 0, width: 2, height: 1 }
  renderer.queue({ kind: 'copy', target, image: source, src: box, dst: box, op: 'src' })
  renderer.free_image(source)
  await renderer.flush({ wait: true })
  assert.deepEqual([...target.pixels.subarray(0, 8)], [0x11, 0x22, 0x33, 0xff, 0x44, 0x55, 0x66, 0xff])
  assert.equal(renderer.images.has(source), false, 'the source is freed once no op references it')
  assert.equal(source.pixels, null)
})

await test('a closed window does not stay in the prime source table', async () => {
  const { state, renderer } = headless_state()
  const window = attach_window(state, 0x600003, 4, 4)
  const image = renderer.image(4, 4)
  const pixmap = attach_pixmap(state, 0x600004, image)
  attach(window, pixmap, image, { window: window.id, pixmap: pixmap.id })
  const backend = state.backend
  backend.exportImages = [renderer.image(8, 8)]
  backend.primeFront = null
  backend.primeFlipTo = null
  backend.primeStaged = null
  const screen = { x: 0, y: 0, width: 8, height: 8 }
  const result = await compose_and_present(state, [screen])
  assert.equal(result, null, 'composition succeeds')
  assert.equal(backend.primeSources[0].seen.has(window.id), true, 'the presented window is remembered')
  window.mapped = false
  state.resources.delete(window.id)
  state.resources.get(state.screen.root).children = []
  await compose_and_present(state, [screen])
  assert.equal(backend.primeSources[0].seen.has(window.id), false, 'the closed window leaves the table')
  assert.equal(backend.primeSources[0].shade.has(window.id), false)
})

await test('a scanout export image destroys its Vulkan image and memory once', async () => {
  const calls = []
  const ctx = {
    device: 7,
    instance: 9,
    loader: {
      async resolve(_instance, name) {
        return name === 'vkFreeMemory' ? async (_device, memory) => calls.push(['free', memory]) : null
      },
    },
  }
  const image = {
    handle: 11,
    memory: 13,
    context: ctx,
    destroy: (_device, handle) => calls.push(['destroy', handle]),
  }
  await destroy_image_record(image)
  assert.deepEqual(calls, [['destroy', 11], ['free', 13]])
  assert.equal(image.handle, null)
  assert.equal(image.memory, null)
  await destroy_image_record(image)
  assert.equal(calls.length, 2, 'a second release is a no-op')
})

await test('disposing scanout targets destroys the Vulkan image as well as the DRM handle', async () => {
  const calls = []
  const ctx = {
    device: 7,
    instance: 9,
    loader: { async resolve() { return null } },
  }
  const image = { handle: 11, memory: null, gemHandle: 5, context: ctx, destroy: () => calls.push('destroy') }
  const ops = {
    load_shim: async () => ({ close: async () => null }),
    gem_close: async () => calls.push('gem_close'),
    rm_fb: async () => calls.push('rm_fb'),
  }
  await dispose_scanout_targets(3, [image], [21], ops)
  assert.deepEqual(calls, ['destroy', 'gem_close', 'rm_fb'])
})

await test('a non-waiting flush drains images queued for release', async () => {
  const calls = []
  const image = { handle: 5, memory: null, view: null, framebuffer: null, destroy: () => calls.push('destroy') }
  const renderer = {
    ctx: { device: 1, instance: 2, loader: { async resolve() { return null } } },
    pending: false,
    ops: [],
    images: new Set([image]),
    pendingImages: new Set(),
    pendingFrees: new Set([image]),
    setCache: new Map(),
    views: new Map(),
    framebuffers: new Map(),
  }
  await flush_renderer(renderer, { wait: false })
  assert.deepEqual(calls, ['destroy'])
  assert.equal(renderer.images.has(image), false, 'the renderer no longer tracks the image')
  assert.equal(renderer.pendingFrees.size, 0, 'the free queue is drained')
})
