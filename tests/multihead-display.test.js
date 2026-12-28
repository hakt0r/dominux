// multihead-display — DRM event routing by (card, CRTC), canonical clock,
// hotplug plumbing, poll fds, layout resizing and input/pointer bounds.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { DRM_EVENT_FLIP_COMPLETE, DRM_EVENT_HOTPLUG } from '../src/backend/drm_common.js'
import { drain_drm } from '../src/backend/drm-drain.js'
import { display_poll_fds } from '../src/backend/display.js'
import { active_heads, install_aliases, multihead_guard } from '../src/backend/head-model.js'
import { relayout_screen } from '../src/backend/head-layout.js'
import { present_direct } from '../src/backend/direct.js'
import { create_device, motion_event } from '../src/backend/evdev_events.js'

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

const makeHead = (index, options = {}) => {
  const width = options.width ?? 20
  const height = options.height ?? 10
  const crtcId = options.crtcId ?? 10 + index
  const cardIndex = options.cardIndex ?? 0
  const exportFbs = [100 + index * 10, 101 + index * 10, 102 + index * 10]
  const mode = modeOf(width, height)
  return {
    id: 10 + index,
    outputId: 10 + index,
    name: `HEAD-${index}`,
    cardIndex,
    cardFd: options.cardFd ?? 5,
    connectorId: 20 + index,
    drmCrtcId: crtcId,
    crtc: crtcId,
    planeId: 200 + index,
    mode,
    modeId: crtcId,
    x: options.x ?? 0,
    y: options.y ?? 0,
    width,
    height,
    mmWidth: 300,
    mmHeight: 200,
    active: options.active !== false,
    primary: options.primary === true,
    kms: {
      cardIndex,
      crtcId,
      planeId: 200 + index,
      connectorId: 20 + index,
      mode,
      width,
      height,
      fbId: exportFbs[0],
      modeId: crtcId,
    },
    exportImages: [{}, {}, {}],
    exportFbs,
    primeFront: 0,
    primeFlipTo: 1,
    flipPending: true,
    flipIndex: null,
    flipCount: 0,
    firstFrame: true,
    modeSet: true,
    lastFlip: null,
    primeMissed: [[], [], []],
    active_: true,
  }
}

const setup = () => {
  const state = create_state({ width: 40, height: 10 })
  const headA = makeHead(0, { primary: true, x: 0, width: 20, crtcId: 10 })
  const headB = makeHead(1, { x: 20, width: 20, crtcId: 20, cardIndex: 1, cardFd: 6 })
  const disabled = makeHead(2, { x: 0, width: 20, crtcId: 30, active: false })
  const backend = {
    heads: [headA, headB, disabled],
    multihead: true,
    drms: new Map([
      [0, { index: 0, path: '/dev/dri/card0', drm: { fd: 5 } }],
      [1, { index: 1, path: '/dev/dri/card1', drm: { fd: 6 } }],
    ]),
    pixmapFbs: new Set(),
    monoOffset: 0,
    direct: null,
    directPending: false,
    needFullCompose: false,
    layoutOrigin: { x: 0, y: 0 },
    residualDamage: [],
    sceneDirty: false,
  }
  state.backend = backend
  install_aliases(backend)
  state.input.pointer = { x: 39, y: 9 }
  state.input.evdev = [{ width: 40, height: 10 }]
  return { state, backend, headA, headB, disabled }
}

const flipEvent = (crtcId, cardIndex, frame, tvUsec) => ({
  type: DRM_EVENT_FLIP_COMPLETE,
  cardIndex,
  crtcId,
  tvSec: 10,
  tvUsec,
  ust: 10000000 + tvUsec,
  frame,
})

await test('flip events complete only the matching head by card and crtc', async () => {
  const { state, backend, headA, headB, disabled } = setup()
  const done = []
  state.flipDone = (target, key, msc, ust) => done.push({ key, msc, ust })
  const tokenB = { pending: new Set([headB]), finished: false }
  headB.frameKey = tokenB
  backend.readDrmEvents = async (fd, cardIndex) => {
    if (cardIndex === 0) {
      return [
        flipEvent(10, 0, 100, 500000),
        flipEvent(99, 0, 5, 500000),
        flipEvent(30, 0, 6, 500000),
      ]
    }
    return [flipEvent(20, 1, 50, 516667)]
  }
  await drain_drm(state)
  assert.equal(headA.flipPending, false, 'head A completed')
  assert.equal(headA.primeFront, 1, 'head A settled its pending export')
  assert.equal(headA.kms.fbId, 101, 'head A CRTC now scans the flipped fb')
  assert.equal(headA.flipCount, 1, 'head A counted one flip')
  assert.equal(headA.firstFrame, false)
  assert.equal(headB.flipPending, false, 'head B completed from card 1')
  assert.equal(headB.primeFront, 1)
  assert.equal(headB.kms.fbId, 111)
  assert.equal(disabled.flipCount, 0, 'a disabled head ignores its crtc event')
  assert.equal(done.length, 1, 'only the head with a bound token completed a present')
  assert.equal(done[0].key, tokenB)
  assert.equal(done[0].msc, 101, 'the non-anchor head uses the canonical clock')
  assert.equal(state.presentClock.origin, 100, 'the primary head anchored the clock')
})

await test('a frame token shared by two heads completes once after both flips', async () => {
  const { state, headA, headB } = setup()
  const token = { pending: new Set([headA, headB]), finished: false }
  headA.frameKey = token
  headB.frameKey = token
  const done = []
  state.flipDone = (target, key, msc, ust) => done.push({ key, msc, ust })
  const events = [flipEvent(10, 0, 10, 100000), flipEvent(20, 1, 20, 100000)]
  state.backend.readDrmEvents = async (fd, cardIndex) => cardIndex === 0 ? [events[0]] : [events[1]]
  await drain_drm(state)
  assert.equal(done.length, 1, 'the shared frame completes once')
  assert.equal(done[0].key, token)
  assert.equal(token.finished, true)
})

await test('hotplug events are collected and wake the existing rescan', async () => {
  const { state, backend } = setup()
  state.randrRescanAt = 123456
  backend.readDrmEvents = async (fd, cardIndex) => cardIndex === 0 ? [{ type: DRM_EVENT_HOTPLUG, cardIndex: 0 }] : []
  await drain_drm(state)
  assert.equal(backend.hotplugEvents.length, 1, 'the hotplug event is retained for M2')
  assert.equal(backend.hotplugPending, true)
  assert.equal(state.randrRescanAt, 0, 'the rescan throttle is cleared for an immediate pass')
})

await test('poll fds include every opened card and each input fd once', () => {
  const { state } = setup()
  const fds = display_poll_fds(state, [{ fd: 7, kind: 'input' }, { fd: 5, kind: 'input' }])
  assert.deepEqual(fds, [
    { fd: 5, kind: 'drm' },
    { fd: 6, kind: 'drm' },
    { fd: 7, kind: 'input' },
  ])
})

await test('relayout resizes the root, clamps the pointer and updates evdev bounds', () => {
  const { state, backend, headB } = setup()
  const laid = relayout_screen(state)
  assert.equal(laid.width, 40)
  assert.equal(state.screen.width, 40)
  assert.equal(state.input.evdev[0].width, 40, 'input device follows the root width')
  assert.equal(state.input.pointer.x, 39, 'pointer survives inside the root')
  headB.active = false
  const shrunk = relayout_screen(state)
  assert.equal(shrunk.width, 20, 'removing the right head shrinks the root')
  assert.equal(state.screen.width, 20)
  assert.equal(state.screen.height, 10)
  assert.equal(state.input.pointer.x, 19, 'the pointer is clamped on shrink')
  assert.equal(state.input.evdev[0].width, 20, 'input device bounds shrink too')
  assert.equal(state.screen.mmWidth, 300, 'the physical width follows the primary head')
  assert.equal(headB.active, false)
  assert.equal(active_heads(backend).length, 1)
})

await test('an active magnify view is recomputed on a root resize', () => {
  const { state, headB } = setup()
  state.config = { magnify: true }
  state.scale = { milli: 2000 }
  relayout_screen(state)
  assert.equal(state.view.active, true)
  assert.equal(state.view.width, 20, '40 physical pixels at 2x are 20 logical pixels')
  headB.active = false
  relayout_screen(state)
  assert.equal(state.screen.width, 20)
  assert.equal(state.view.width, 10, 'the view follows the shrunk root')
})

await test('evdev motion follows the resized root bounds', () => {
  const { state, headB } = setup()
  const device = create_device({ width: 40, height: 10 })
  state.input.evdev = [device]
  relayout_screen(state)
  assert.equal(device.width, 40, 'wider root keeps 40 columns')
  device.dx = 100
  const right = motion_event(device, { x: 30, y: 5 }, 1)
  assert.equal(right.x, 39, 'the pointer can reach the right-hand output edge')
  headB.active = false
  relayout_screen(state)
  assert.equal(device.width, 20, 'the evdev scaling follows the shrunk root')
  device.dx = 100
  const clamped = motion_event(device, { x: 19, y: 5 }, 2)
  assert.equal(clamped.x, 19, 'motion clamps at the new right edge')
  assert.equal(state.input.pointer.x, 19)
})

await test('direct scanout is refused while more than one head is active', async () => {
  const { state, backend } = setup()
  backend.directEnabled = true
  backend.modeSet = true
  assert.equal(multihead_guard(backend), true)
  assert.equal(await present_direct(state, { id: 1 }, { id: 2 }), false)
})
