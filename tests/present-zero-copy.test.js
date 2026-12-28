// present-zero-copy — a GPU present becomes the window's content where it lies:
// no copy into a window image, completion on the flip that carried it, and the
// idle fence only once a later frame has stopped sampling the buffer.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, take_output } from '../src/server/connection.js'
import { compose_and_present } from '../src/backend/compositor.js'
import { renderer_of } from '../src/server/render_ops.js'
import { install_software } from '../src/backend/vk/software.js'
import { drawable_image } from '../src/server/drawables.js'
import { present, select_input } from '../src/server/present.js'
import { attach, can_sample, detach_pixmap, source_image } from '../src/server/present-source.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { PRESENT_EVENT, PRESENT_EVENT_MASK } from 'rt:x11/server/protocol/present.js'
import { setup_request } from './wire.js'

const WIDTH = 16
const HEIGHT = 16
const PIXMAP = 4
const the_null = () => null
const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
const image = (handle) => ({ handle, width: PIXMAP, height: PIXMAP, imported: true })
const view = (packet) => new DataView(packet.buffer, packet.byteOffset, packet.byteLength)

const scene = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT, config: { noauth: true } })
  install_extensions(state)
  const client = create_client(state, 0, 'present')
  client.setupDone = true
  take_output(client)
  const window = {
    type: 'window',
    id: client.base | 0x30,
    owner: client.id,
    parent: ROOT_WINDOW,
    children: [],
    x: 0,
    y: 0,
    width: PIXMAP,
    height: PIXMAP,
    borderWidth: 0,
    depth: 32,
    class: 1,
    mapped: true,
    attributes: { eventMasks: new Map(), cursor: 0, dontPropagate: 0, backgroundNone: true },
  }
  state.resources.set(window.id, window)
  state.resources.get(ROOT_WINDOW).children.push(window.id)
  return { state, client, window, ops: [] }
}

const backend = (state, ops) => {
  let images = 0
  const screen = () => ({ handle: `image-${++images}`, width: WIDTH, height: HEIGHT })
  state.backend = {
    headless: false,
    nested: false,
    renderer: {
      software: false,
      image: () => screen(),
      queue: (op) => ops.push(op),
      flush: () => null,
      free_image: the_null,
    },
    scanoutImage: screen(),
    exportImages: [screen(), screen(), screen()],
    exportFbs: [10, 11, 12],
    primeFront: 0,
    primeBack: 0,
    primeFlipTo: null,
    primeStaged: null,
    primeMissed: [[], [], []],
    flipPending: true,
    display: { poll_fds: [] },
    presentScanout: () => null,
  }
  return state.backend
}

const add_pixmap = (state, client, id) => {
  const pixmap = {
    type: 'pixmap',
    id,
    owner: client.id,
    width: PIXMAP,
    height: PIXMAP,
    depth: 32,
    bpp: 32,
    stride: PIXMAP * 4,
    offsets: [0],
    fd: 7,
    image: image(`pixmap-${id}`),
    imageWidth: PIXMAP,
    imageHeight: PIXMAP,
  }
  state.resources.set(id, pixmap)
  return pixmap
}

const deliver = (state, window, pixmap, serial, idleFence) =>
  present(state, {
    window: window.id,
    pixmap: pixmap.id,
    serial,
    idleFence,
    xOffset: 0,
    yOffset: 0,
    waitFence: 0,
    targetMsc: 0,
    divisor: 0,
    remainder: 0,
    options: 0,
    notifies: [],
  })

const events = (client) => client.out.map(view).filter((packet) => packet.getUint8(0) === 35)

const complete_msc = (packet) => packet.getUint32(32, true)
const event_type = (packet) => packet.getUint16(8, true)

await test('a GPU pixmap is sampled, not copied into a window image', async () => {
  const { state, client, window, ops } = scene()
  backend(state, ops)
  const pixmap = add_pixmap(state, client, client.base | 0x31)
  assert.equal(can_sample(state, window, pixmap, pixmap.image, { xOffset: 0, yOffset: 0 }), true)
  deliver(state, window, pixmap, 1, 0)
  await settle()
  await state.flushReadbacks(state)
  assert.equal(source_image(window), pixmap.image, 'the compositor samples the client image')
  assert.equal(window.image, undefined, 'no window image was allocated for the present')
  assert.equal(ops.length, 0, 'no copy op was queued')
})

await test('completion is reported with the flip that carried the frame', async () => {
  const { state, client, window, ops } = scene()
  backend(state, ops)
  await select_input(state, client, client.base | 0x40, window.id, PRESENT_EVENT_MASK.CompleteNotify)
  const pixmap = add_pixmap(state, client, client.base | 0x31)
  deliver(state, window, pixmap, 7, 0)
  await settle()
  await state.flushReadbacks(state)
  client.out = []
  await compose_and_present(state, [{ x: 0, y: 0, width: PIXMAP, height: PIXMAP }])
  assert.equal(events(client).length, 0, 'nothing is completed before the flip')
  state.flipDone(state, 1, 42, 42000)
  await settle()
  const packets = events(client)
  assert.equal(packets.length, 1)
  assert.equal(event_type(packets[0]), PRESENT_EVENT.CompleteNotify)
  assert.equal(complete_msc(packets[0]), 42, 'the completion names the flipped MSC')
})

await test('the replaced buffer idles only after a later frame is flipped', async () => {
  const { state, client, window, ops } = scene()
  const device = backend(state, ops)
  await select_input(state, client, client.base | 0x41, window.id, PRESENT_EVENT_MASK.IdleNotify)
  const first = add_pixmap(state, client, client.base | 0x31)
  const second = add_pixmap(state, client, client.base | 0x32)
  deliver(state, window, first, 1, 5)
  await settle()
  await state.flushReadbacks(state)
  await compose_and_present(state, [{ x: 0, y: 0, width: PIXMAP, height: PIXMAP }])
  state.flipDone(state, 1, 10, 10000)
  await settle()
  deliver(state, window, second, 2, 6)
  await settle()
  await state.flushReadbacks(state)
  client.out = []
  device.primeFront = 1
  await compose_and_present(state, [{ x: 0, y: 0, width: PIXMAP, height: PIXMAP }])
  state.flipDone(state, 2, 20, 20000)
  await settle()
  assert.equal(events(client).length, 0, 'one flip later the old buffer is still held')
  await compose_and_present(state, [{ x: 0, y: 0, width: PIXMAP, height: PIXMAP }])
  state.flipDone(state, 0, 30, 30000)
  await settle()
  const idles = events(client).filter((packet) => event_type(packet) === PRESENT_EVENT.IdleNotify)
  assert.equal(idles.length, 1, 'the first buffer idled')
  assert.equal(idles[0].getUint32(24, true), first.id, 'and it is the replaced pixmap')
  assert.equal(idles[0].getUint32(28, true), 5, 'with its idle fence')
})

await test('a composition that never flips completes its presents once after a second', async () => {
  const { state, client, window, ops } = scene()
  backend(state, ops)
  await select_input(state, client, client.base | 0x42, window.id, PRESENT_EVENT_MASK.CompleteNotify)
  const pixmap = add_pixmap(state, client, client.base | 0x31)
  deliver(state, window, pixmap, 9, 0)
  await settle()
  await state.flushReadbacks(state)
  client.out = []
  await compose_and_present(state, [{ x: 0, y: 0, width: PIXMAP, height: PIXMAP }])
  const real_now = Date.now
  Date.now = () => real_now() + 1100
  try {
    await state.flushReadbacks(state)
  } finally {
    Date.now = real_now
  }
  const packets = events(client)
  assert.equal(packets.length, 1, 'the lost flip completes the present')
  assert.equal(event_type(packets[0]), PRESENT_EVENT.CompleteNotify)
  state.flipDone(state, 0, 50, 50000)
  await settle()
  assert.equal(events(client).length, 1, 'the late flip does not report it twice')
})

await test('a pixmap with a cached image presents without a pin or import', async () => {
  const { state, client, window, ops } = scene()
  backend(state, ops)
  const pixmap = add_pixmap(state, client, client.base | 0x34)
  let pins = 0
  Object.defineProperty(pixmap, 'pins', {
    get: () => 0,
    set: () => {
      pins += 1
    },
  })
  deliver(state, window, pixmap, 3, 0)
  await settle()
  await state.flushReadbacks(state)
  assert.equal(pins, 0, 'the cached image is sampled in place')
  assert.equal(source_image(window), pixmap.image)
})

await test('a resized window never samples the source it replaced', () => {
  const { state, client, window } = scene()
  backend(state, [])
  const pixmap = add_pixmap(state, client, client.base | 0x35)
  attach(window, pixmap, pixmap.image, { window: window.id })
  assert.equal(source_image(window), pixmap.image, 'a matching source is sampled')
  window.width = PIXMAP - 1
  assert.equal(source_image(window), null, 'a resized window falls back instead of cropping a stale frame')
})

await test('a replaced source is never sampled while the old buffer is still held', async () => {
  const { state, client, window, ops } = scene()
  backend(state, ops)
  const first = add_pixmap(state, client, client.base | 0x36)
  const second = add_pixmap(state, client, client.base | 0x37)
  deliver(state, window, first, 1, 5)
  await settle()
  await state.flushReadbacks(state)
  await compose_and_present(state, [{ x: 0, y: 0, width: PIXMAP, height: PIXMAP }])
  state.flipDone(state, 1, 10, 10000)
  await settle()
  deliver(state, window, second, 2, 6)
  await settle()
  await state.flushReadbacks(state)
  assert.equal(source_image(window), second.image, 'the compositor samples the newest buffer')
  assert.notEqual(source_image(window), first.image, 'a replaced buffer is never sampled again')
  assert.equal(state.presentRetired.length, 1, 'the old buffer waits for the flip that stopped using it')
})

await test('a changed retained source is re-sampled on every export buffer', async () => {
  const screen_width = 16
  const screen_height = 16
  const bar_height = 4
  const state = create_state({ width: screen_width, height: screen_height })
  state.backend = { headless: true, display: { poll_fds: [] } }
  const renderer = install_software(state)
  const backend = state.backend
  backend.exportImages = [
    renderer.image(screen_width, screen_height),
    renderer.image(screen_width, screen_height),
    renderer.image(screen_width, screen_height),
  ]
  backend.primeFront = 0
  backend.primeBack = 0
  backend.primeFlipTo = null
  backend.primeStaged = null
  backend.primeMissed = [[], [], []]
  backend.flipPending = false
  backend.modeSet = true
  backend.presentScanout = () => {
    backend.primeFront = backend.primeBack
    backend.primeFlipTo = null
    backend.flipPending = false
    return null
  }
  const add = (id, x, y, width, height) => {
    const record = {
      type: 'window',
      id,
      width,
      height,
      depth: 24,
      visual: 0x21,
      parent: ROOT_WINDOW,
      children: [],
      x,
      y,
      borderWidth: 0,
      mapped: true,
      class: 1,
      painted: true,
      attributes: { backgroundPixel: 0, borderPixel: 0 },
    }
    state.resources.set(id, record)
    state.resources.get(ROOT_WINDOW).children.push(id)
    return record
  }
  const paint = (record, pattern) => {
    const image = drawable_image(state, record)
    const bytes = new Uint8Array(record.width * record.height * 4)
    for (let index = 0; index < record.width * record.height; index++) bytes.set(pattern, index * 4)
    renderer.queue({
      kind: 'upload',
      image,
      x: 0,
      y: 0,
      width: record.width,
      height: record.height,
      stride: record.width * 4,
      bytes,
    })
    return image
  }
  const source = (pattern) => {
    const image = renderer.image(screen_width, screen_height - bar_height)
    const bytes = new Uint8Array(screen_width * (screen_height - bar_height) * 4)
    for (let index = 0; index < screen_width * (screen_height - bar_height); index++) bytes.set(pattern, index * 4)
    renderer.queue({
      kind: 'upload',
      image,
      x: 0,
      y: 0,
      width: screen_width,
      height: screen_height - bar_height,
      stride: screen_width * 4,
      bytes,
    })
    return image
  }
  const at = (image) => {
    const offset = ((screen_height - 2) * screen_width + 4) * 4
    return [...image.pixels.subarray(offset, offset + 4)]
  }
  add(0x400001, 0, 0, screen_width, bar_height)
  const chrome = add(0x400002, 0, bar_height, screen_width, screen_height - bar_height)
  const pixmap = { type: 'pixmap', id: 0x500001, width: screen_width, height: screen_height - bar_height, depth: 24 }
  state.resources.set(pixmap.id, pixmap)
  const first = source([0x40, 0x40, 0x20, 0xff])
  attach(chrome, pixmap, first, { xOffset: 0, yOffset: 0 })

  const full = { x: 0, y: 0, width: screen_width, height: screen_height }
  const bar = { x: 0, y: 0, width: screen_width, height: bar_height }
  await compose_and_present(state, [full])
  await compose_and_present(state, [bar])
  assert.deepEqual(at(backend.exportImages[0]), [0x40, 0x40, 0x20, 0xff], 'the first export shows the first source')
  assert.deepEqual(at(backend.exportImages[1]), [0x40, 0x40, 0x20, 0xff], 'the second export shows the first source')

  const second = source([0x90, 0x40, 0x20, 0xff])
  attach(chrome, pixmap, second, { xOffset: 0, yOffset: 0 })
  await compose_and_present(state, [bar])
  await compose_and_present(state, [bar])
  assert.deepEqual(at(backend.exportImages[0]), [0x90, 0x40, 0x20, 0xff], 'a new source reaches the first export')
  assert.deepEqual(at(backend.exportImages[1]), [0x90, 0x40, 0x20, 0xff], 'a new source reaches the second export')
})

await test('freeing a sampled pixmap drops the source and repaints the window', () => {
  const { state, client, window } = scene()
  backend(state, [])
  const pixmap = add_pixmap(state, client, client.base | 0x33)
  attach(window, pixmap, pixmap.image, { window: window.id })
  assert.equal(source_image(window), pixmap.image)
  const sources = detach_pixmap(pixmap)
  assert.equal(sources.length, 1, 'the source is handed back to the presenter')
  assert.equal(source_image(window), null, 'the compositor no longer samples it')
  assert.equal(pixmap.presentWindows.size, 0, 'the window is forgotten')
  assert.notEqual(window.painted, true, 'the window has no pixels of its own to fall back to')
})
