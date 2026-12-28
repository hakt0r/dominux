// multihead-compositor — the virtual root composes root damage once, blits
// each head's crop into its own export buffer and leaves idle heads untouched.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import { compose_and_present } from '../src/backend/compositor.js'
import { complete_head_flip, flush_head_renders } from '../src/backend/head-present.js'
import { active_heads, install_aliases } from '../src/backend/head-model.js'
import { install_software } from '../src/backend/vk/software.js'
import { drawable_image } from '../src/server/drawables.js'
import { DRM_EVENT_FLIP_COMPLETE } from '../src/backend/drm_common.js'

const WHITE = [0xff, 0xff, 0xff, 0xff]
const RED = [0x11, 0x22, 0xee, 0xff]
const GREEN = [0x11, 0xee, 0x22, 0xff]
const BLUE = [0xee, 0x22, 0x11, 0xff]
const SENTINEL = [0xaa, 0xbb, 0xcc, 0xdd]

const modeOf = (width, height) => ({
  name: `${width}x${height}`,
  clock: 0,
  hdisplay: width,
  vdisplay: height,
  vrefresh: 60,
  htotal: width + 160,
  vtotal: height + 40,
  hsyncStart: width + 8,
  hsyncEnd: width + 16,
  vsyncStart: height + 1,
  vsyncEnd: height + 4,
  flags: 0,
  type: 0,
})

const at = (image, x, y) => {
  const offset = (y * image.width + x) * 4
  return [...image.pixels.subarray(offset, offset + 4)]
}

const paint = (image, color) => {
  for (let offset = 0; offset < image.pixels.length; offset += 4) image.pixels.set(color, offset)
}

const makeHead = (renderer, rootImage, entry, index, height) => {
  const exportImages = [0, 1, 2].map(() => renderer.image(entry.width, height))
  const exportFbs = exportImages.map((_, slot) => 100 + index * 10 + slot)
  const mode = modeOf(entry.width, height)
  const crtcId = 40 + index
  return {
    id: 10 + index,
    outputId: 10 + index,
    name: `HEAD-${index}`,
    cardIndex: 0,
    cardPath: '/dev/dri/card0',
    cardFd: 3,
    connectorId: 20 + index,
    drmCrtcId: crtcId,
    crtc: crtcId,
    planeId: 200 + index,
    cursorPlaneId: 0,
    mode,
    modeId: crtcId,
    x: entry.x,
    y: entry.y,
    width: entry.width,
    height,
    mmWidth: 300,
    mmHeight: 200,
    active: true,
    primary: index === 0,
    kms: {
      cardIndex: 0,
      crtcId,
      planeId: 200 + index,
      cursorPlaneId: 0,
      modeId: crtcId,
      connectorId: 20 + index,
      mode,
      width: entry.width,
      height,
      fbId: exportFbs[0],
    },
    modeSet: true,
    outputOff: false,
    active_: true,
    exportImages,
    exportFbs,
    primeFront: 0,
    primeBack: 0,
    primeFlipTo: null,
    primeStaged: null,
    primeAwait: null,
    primeAwaitAt: 0,
    flipPending: false,
    flipIndex: null,
    flipCount: 0,
    flipFallbacks: 0,
    flipIssuedAt: 0,
    nextFrameAt: 0,
    lastFlip: null,
    scanoutFb: exportFbs[0],
    firstFrame: false,
    pendingFlip: null,
    residualDamage: [],
    frameKey: null,
    primeMissed: exportImages.map(() => []),
    primeSources: null,
    cpuScanout: false,
    buffers: null,
    scanoutShadow: null,
    cpuImage: null,
    scanoutImage: rootImage,
    ownsScanoutImage: false,
    direct: null,
    cursorCaps: { width: 64, height: 64 },
  }
}

const setup = (layout = [{ x: 0, width: 20 }, { x: 20, width: 20 }], height = 10) => {
  const width = Math.max(...layout.map((entry) => entry.x + entry.width))
  const state = create_state({ width, height })
  state.backend = { headless: true, display: { poll_fds: [] }, wallpaperDirty: false }
  const renderer = install_software(state)
  const backend = state.backend
  const rootImage = backend.scanoutImage
  backend.rootImage = rootImage
  backend.multihead = true
  backend.needFullCompose = false
  backend.layoutOrigin = { x: 0, y: 0 }
  backend.layoutKey = `0,0,${width},${height}`
  backend.headRenderPending = false
  backend.pixmapFbs = new Set()
  backend.monoOffset = 0
  backend.flips = []
  backend.flipOps = {
    page_flip: async (fd, crtcId, fbId) => {
      backend.flips.push({ crtcId, fbId })
      return { ok: true }
    },
    atomic_flip: async () => ({ ok: false, message: 'no' }),
    commit_plane: async () => null,
  }
  const heads = layout.map((entry, index) => makeHead(renderer, rootImage, entry, index, height))
  backend.heads = heads
  install_aliases(backend)
  return { state, renderer, backend, heads, rootImage }
}

const eventOf = (head, frame) => ({
  type: DRM_EVENT_FLIP_COMPLETE,
  cardIndex: 0,
  crtcId: head.drmCrtcId,
  tvSec: 100,
  tvUsec: frame * 1000,
  ust: 100000000 + frame * 1000,
  frame,
})

const completeFlips = (state) => {
  for (const head of active_heads(state.backend)) {
    if (head.flipPending === true) complete_head_flip(state, head, eventOf(head, head.flipCount + 1))
  }
}

const present = async (state, rects, complete = true) => {
  const result = await compose_and_present(state, rects)
  assert.equal(result, null, 'the multi-head frame composes')
  await flush_head_renders(state)
  if (complete === true) completeFlips(state)
  return result
}

const addWindow = (state, id, options) => {
  const record = {
    type: 'window',
    id,
    parent: ROOT_WINDOW,
    children: [],
    x: options.x,
    y: options.y,
    width: options.width,
    height: options.height,
    borderWidth: 0,
    depth: options.depth ?? 24,
    class: 1,
    mapped: true,
    visual: 0x21,
    painted: true,
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(ROOT_WINDOW).children.push(id)
  const renderer = state.backend.renderer
  const image = drawable_image(state, record)
  const bytes = new Uint8Array(record.width * record.height * 4)
  for (let index = 0; index < record.width * record.height; index++) bytes.set(options.color, index * 4)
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
  return record
}

await test('a box on head B renders only in head B and leaves head A untouched', async () => {
  const { state, backend, heads } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  await present(state, [])
  const [headA, headB] = heads
  for (const image of headA.exportImages) paint(image, SENTINEL)
  addWindow(state, 0x400001, { x: 22, y: 2, width: 4, height: 3, color: RED })
  await present(state, [{ x: 22, y: 2, width: 4, height: 3 }])
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 2, 2), RED, 'head B shows the box')
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 10, 8), WHITE, 'head B shows the crop of the root')
  for (const image of headA.exportImages) {
    assert.deepEqual(at(image, 5, 5), SENTINEL, 'idle head A exports were not written')
  }
})

await test('damage crossing the head boundary is clipped into each head crop', async () => {
  const { state, backend, heads } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  await present(state, [])
  addWindow(state, 0x400002, { x: 16, y: 0, width: 10, height: 4, color: BLUE })
  await present(state, [{ x: 16, y: 0, width: 10, height: 4 }])
  const [headA, headB] = heads
  assert.deepEqual(at(headA.exportImages[headA.primeFront], 18, 1), BLUE, 'head A shows its clipped edge')
  assert.deepEqual(at(headA.exportImages[headA.primeFront], 5, 1), WHITE, 'outside the clipped edge stays wallpaper')
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 0, 1), BLUE, 'head B starts at local zero')
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 5, 1), BLUE, 'head B keeps the visible run')
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 10, 1), WHITE, 'past the window stays wallpaper')
})

await test('an idle head is skipped while a busy head carries damage to its next flip', async () => {
  const { state, backend, heads } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  await present(state, [])
  const [headA, headB] = heads
  for (const image of headA.exportImages) paint(image, SENTINEL)
  addWindow(state, 0x400003, { x: 22, y: 2, width: 2, height: 2, color: RED })
  await compose_and_present(state, [{ x: 22, y: 2, width: 2, height: 2 }])
  await flush_head_renders(state)
  assert.equal(headB.flipPending, true, 'the first B flip is still in flight')
  addWindow(state, 0x400004, { x: 30, y: 2, width: 3, height: 3, color: GREEN })
  await present(state, [{ x: 30, y: 2, width: 3, height: 3 }], false)
  assert.ok(headB.residualDamage.length > 0, 'damage while B is busy is kept as residual')
  for (const image of headA.exportImages) assert.deepEqual(at(image, 5, 5), SENTINEL)
  completeFlips(state)
  await present(state, [])
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 3, 2), RED, 'the earlier red box is carried')
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 10, 2), GREEN, 'the residual green box is drawn')
  for (const image of headA.exportImages) assert.deepEqual(at(image, 5, 5), SENTINEL, 'head A stayed idle')
})

await test('the software cursor is composed into the virtual root and only the pointer head crop', async () => {
  const { state, backend, heads } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  await present(state, [])
  const [headA, headB] = heads
  for (const image of headA.exportImages) paint(image, SENTINEL)
  const renderer = backend.renderer
  const cursor = renderer.image(2, 2)
  const bytes = new Uint8Array(16)
  for (let index = 0; index < 4; index++) bytes.set(GREEN, index * 4)
  renderer.queue({ kind: 'upload', image: cursor, x: 0, y: 0, width: 2, height: 2, stride: 8, bytes })
  state.cursorImage = cursor
  state.cursor = { width: 2, height: 2, hotspotX: 0, hotspotY: 0 }
  state.cursorVisible = true
  state.backend.cursorInHardware = false
  state.input.pointer = { x: 23, y: 3 }
  await present(state, [{ x: 23, y: 3, width: 2, height: 2 }])
  assert.deepEqual(at(headB.exportImages[headB.primeFront], 3, 3), GREEN, 'the cursor lands on head B')
  for (const image of headA.exportImages) assert.deepEqual(at(image, 5, 5), SENTINEL, 'head A has no pointer')
})

await test('the wallpaper cache is sized to the virtual root bounds', async () => {
  const { state, backend } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  await present(state, [])
  assert.equal(backend.wallpaper.image.width, 40, 'the wallpaper spans the virtual root width')
  assert.equal(backend.wallpaper.image.height, 10, 'the wallpaper spans the virtual root height')
  assert.equal(backend.wallpaper.key[0], 40, 'the wallpaper key records the layout width')
  assert.equal(backend.wallpaper.key[1], 10, 'the wallpaper key records the layout height')
})

await test('a first frame already in flight does not schedule a second full compose', async () => {
  const { state, backend, heads } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  for (const head of heads) head.firstFrame = true
  assert.equal(await compose_and_present(state, []), null)
  await flush_head_renders(state)
  for (const head of heads) assert.equal(head.flipPending, true, 'the first flip is in flight')
  const flips = backend.flips.length
  assert.equal(await compose_and_present(state, []), null)
  assert.equal(backend.flips.length, flips, 'no second flip was issued')
  for (const head of heads) assert.equal(head.residualDamage.length, 0, 'no full residual was queued while busy')
})

const stuck_renderer = (wait_status) => {
  const renderer = {
    software: false,
    pending: false,
    pendingBuffers: [],
    ops: [],
    serial: Promise.resolve(),
    fence: 9n,
    scratch: { fences: {}, commandBuffers: {} },
    ctx: {
      device: 1n,
      instance: null,
      loader: {
        resolve: async (instance, name) =>
          name === 'vkGetFenceStatus'
            ? async () => 1
            : name === 'vkWaitForFences'
            ? async () => wait_status
            : async () => 0,
      },
    },
    image: (width, height) => ({ width, height, handle: 1 }),
    free_image: () => {},
    queue: (op) => renderer.ops.push(op),
    flush: async ({ wait = false } = {}) => {
      renderer.ops = []
      renderer.pending = !wait
      return null
    },
  }
  return renderer
}

const capture_errors = async (body) => {
  const messages = []
  const original = console.error
  console.error = (...args) => messages.push(args.map(String).join(' '))
  try {
    await body()
  } finally {
    console.error = original
  }
  return messages
}

const stalled_setup = async (wait_status) => {
  const { state, backend, heads } = setup()
  state.resources.get(ROOT_WINDOW).attributes.backgroundPixel = 0x00ffffff
  backend.needFullCompose = true
  await present(state, [])
  backend.renderer = stuck_renderer(wait_status)
  assert.equal(await compose_and_present(state, [{ x: 0, y: 0, width: 20, height: 10 }]), null)
  assert.equal(backend.headRenderPending, true, 'the renderer ops were actually flushed')
  for (const head of heads) head.renderStartedAt = Date.now() - 1000
  return { state, backend, heads }
}

await test('a stalled head render logs a diagnostic and completes after the wait', async () => {
  const { state, backend, heads } = await stalled_setup(0)
  const messages = await capture_errors(async () => {
    assert.equal(await flush_head_renders(state), null)
  })
  assert.ok(
    messages.some((line) => line.includes('head render stalled') && line.includes(heads[0].name)),
    'the stalled head was named',
  )
  assert.equal(backend.headRenderPending, false)
  assert.equal(heads[0].flipPending, true, 'the frame flips once the wait completes')
})

await test('a failed wait_renderer is returned instead of flipping the frame', async () => {
  const { state, backend, heads } = await stalled_setup(-1)
  const flips = backend.flips.length
  const messages = await capture_errors(async () => {
    const result = await flush_head_renders(state)
    assert.ok(result instanceof Error, 'the wait failure is an error value')
  })
  assert.ok(messages.some((line) => line.includes('head render stalled')), 'the stall was logged')
  assert.equal(backend.flips.length, flips, 'no flip was issued')
  assert.equal(heads[0].flipPending, false)
  assert.notEqual(heads[0].pendingFlip, null, 'the frame stays pending for a retry')
})
