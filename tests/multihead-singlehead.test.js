// multihead-singlehead — shrinking the layout back to one head restores the
// single-head presentation path and direct-scanout eligibility.

import { assert, test } from 'test:runner'
import { DRM_EVENT_HOTPLUG } from '../src/backend/drm_common.js'
import { route_drm_event } from '../src/backend/drm-drain.js'
import { randr_configure, randr_rescan } from '../src/backend/modeset.js'
import { active_heads, multihead_guard } from '../src/backend/head-model.js'
import { deactivate_multihead } from '../src/backend/head-mode.js'
import { present_cpu, present_prime } from '../src/backend/kms-present.js'
import { direct_scanout_eligible } from '../src/backend/scanout.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { HOTPLUG_DEBOUNCE_MS } from '../src/backend/hotplug.js'
import { change_of, connector, makeCard, mode, setup, target_of } from './fixtures/multihead-harness.js'

const enable = async (state, ops, connectorId, options = {}) => {
  const target = target_of(state, connectorId)
  const result = await randr_configure(
    state,
    change_of(target, {
      x: options.x ?? 0,
      y: options.y ?? 0,
      primary: options.primary === true,
      mode: target.modes[0],
    }),
    ops,
  )
  assert.equal(result.ok, true)
}

const add_fullscreen = (state) => {
  const width = state.screen.width
  const height = state.screen.height
  const root = state.resources.get(ROOT_WINDOW)
  const window = {
    type: 'window',
    id: 0x400010,
    parent: ROOT_WINDOW,
    children: [],
    x: 0,
    y: 0,
    width,
    height,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    visual: 0x21,
    painted: true,
    attributes: { backgroundPixel: 0, borderPixel: 0 },
    properties: new Map(),
  }
  const pixmap = {
    type: 'pixmap',
    id: 0x400011,
    owner: 0,
    width,
    height,
    depth: 24,
    fd: 7,
    bpp: 32,
    stride: width * 4,
  }
  state.resources.set(window.id, window)
  state.resources.set(pixmap.id, pixmap)
  root.children.push(window.id)
  return { window, pixmap }
}

const two_heads = async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1, dp2] })
  const context = setup({ cards: [card] })
  await enable(context.state, context.ops, 10, { x: 0, primary: true })
  await enable(context.state, context.ops, 11, { x: 1920 })
  context.card = card
  return context
}

await test('unplugging the extra monitor restores the single-head path and direct eligibility', async () => {
  const { state, backend, ops, hooks, card, renderer } = await two_heads()
  assert.equal(backend.multihead, true)
  assert.equal(multihead_guard(backend), true)
  assert.equal(backend.rootImage.width, 3840, 'the virtual root spans both heads')
  const oldRoot = backend.rootImage
  const head = active_heads(backend).find((entry) => entry.connectorId === 10)
  hooks.drm = { ...card.drm, connectors: [card.drm.connectors[0]] }
  route_drm_event(state, { type: DRM_EVENT_HOTPLUG, cardIndex: 0 }, { now: () => 100 })
  ops.now = () => 100 + HOTPLUG_DEBOUNCE_MS
  assert.equal(await randr_rescan(state, ops), true)
  assert.equal(active_heads(backend).length, 1)
  assert.equal(backend.multihead, false, 'the sticky multi-head flag reset')
  assert.equal(multihead_guard(backend), false)
  assert.equal(
    backend.presentScanout,
    head.cpuScanout === true ? present_cpu : present_prime,
    'the single-head presenter was restored',
  )
  assert.equal(head.ownsScanoutImage, false)
  assert.equal(head.scanoutImage, backend.rootImage, 'the single root image is bound to the head')
  assert.equal(backend.rootImage.width, 1920, 'the root image shrinks to the remaining head')
  assert.equal(backend.rootImage.height, 1080)
  assert.notEqual(backend.rootImage, oldRoot, 'a head-sized root image replaced the virtual one')
  assert.ok(renderer.freed.includes(oldRoot), 'the old virtual root image was freed')
  backend.presentDirect = () => false
  const { window, pixmap } = add_fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap), true, 'a fullscreen buffer can use direct scanout again')
})

await test('disabling the extra head through RandR also restores direct eligibility', async () => {
  const { state, backend, ops } = await two_heads()
  const target = target_of(state, 11)
  const result = await randr_configure(state, {
    ...change_of(target, { off: true }),
    mode: null,
    modeId: 0,
    outputIds: [],
  }, ops)
  assert.equal(result.ok, true)
  assert.equal(active_heads(backend).length, 1)
  assert.equal(backend.multihead, false)
  assert.equal(multihead_guard(backend), false)
  assert.equal(backend.presentScanout, present_prime)
  assert.equal(backend.rootImage.width, 1920, 'the root image shrinks to the remaining head')
  assert.equal(backend.rootImage.height, 1080)
  backend.presentDirect = () => false
  const { window, pixmap } = add_fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap), true)
})

await test('restoring single-head resizes and frees the virtual root image', async () => {
  const { state, backend, renderer } = await two_heads()
  const oldRoot = backend.rootImage
  const [kept, extra] = active_heads(backend)
  extra.active = false
  state.screen.width = 1920
  state.screen.height = 1080
  assert.equal(await deactivate_multihead(state), null)
  assert.equal(backend.multihead, false)
  assert.equal(backend.rootImage.width, 1920)
  assert.equal(backend.rootImage.height, 1080)
  assert.notEqual(backend.rootImage, oldRoot)
  assert.ok(renderer.freed.includes(oldRoot), 'the full-root image was freed')
  assert.equal(kept.scanoutImage, backend.rootImage)
})
