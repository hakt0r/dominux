// multihead-startup — CRTC commits are deferred from attach until the first
// composed frame, for startup heads and hotplug-added heads alike.

import { assert, test } from 'test:runner'
import { active_heads } from '../src/backend/head-model.js'
import { compose_damage } from '../src/backend/compositor.js'
import { compose_and_present_heads, flush_head_renders } from '../src/backend/head-present.js'
import { randr_configure, randr_rescan } from '../src/backend/modeset.js'
import { route_drm_event } from '../src/backend/drm-drain.js'
import { DRM_EVENT_HOTPLUG } from '../src/backend/drm_common.js'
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

const commit_flip_ops = (ops, flips = []) => ({
  page_flip: async (fd, crtcId, fbId) => {
    flips.push({ crtcId, fbId })
    return { ok: true }
  },
  atomic_flip: async () => ({ ok: false }),
  commit_plane: async (head, fbId) => {
    const result = await ops.set_crtc(head.cardFd, {
      crtcId: head.drmCrtcId,
      fbId,
      connectors: [head.connectorId],
      mode: head.mode,
    })
    return result instanceof Error ? result : null
  },
})

await test('the first composed frame commits each head CRTC with its composed buffer', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1, dp2] })
  const { state, backend, ops, calls } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  assert.equal(calls.set.length, 0, 'attach does not program an unpainted framebuffer')
  const heads = active_heads(backend)
  assert.equal(heads.length, 2)
  for (const head of heads) {
    assert.equal(head.modeSet, false, 'no CRTC is active before the first frame')
    assert.equal(head.firstFrame, true)
  }
  const flips = []
  backend.flipOps = commit_flip_ops(ops, flips)
  const frame = [{ x: 0, y: 0, width: 3840, height: 1080 }]
  assert.equal(await compose_and_present_heads(state, frame, compose_damage), null)
  assert.equal(calls.set.length, 0, 'the first frame has not been committed yet')
  assert.equal(backend.headRenderPending, false, 'no renderer ops were flushed')
  const expected = new Map(heads.map((head) => [head, head.exportFbs[head.pendingFlip.index]]))
  assert.equal(await flush_head_renders(state), null)
  assert.equal(calls.set.length, 2, 'each head committed its first composed frame')
  assert.equal(flips.length, 0, 'the first frame is a SETCRTC, not a page flip')
  for (const head of heads) {
    const fbId = expected.get(head)
    assert.equal(head.modeSet, true)
    assert.equal(head.firstFrame, false)
    assert.equal(head.kms.fbId, fbId)
    assert.equal(head.scanoutFb, fbId)
    const commit = calls.set.find((entry) => entry.crtcId === head.drmCrtcId)
    assert.ok(commit !== undefined)
    assert.equal(commit.fbId, fbId)
    assert.notEqual(commit.fbId, head.exportFbs[0], 'the composed export buffer carried the commit')
    assert.deepEqual(commit.connectors, [head.connectorId])
    assert.equal(commit.mode.name, head.mode.name)
  }
})

await test('a hotplug-added head commits its CRTC on its first composed frame', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  backend.flipOps = commit_flip_ops(ops)
  hooks.drm = { ...card.drm, connectors: [dp1, dp2] }
  route_drm_event(state, { type: DRM_EVENT_HOTPLUG, cardIndex: 0 }, { now: () => 100 })
  ops.now = () => 100 + HOTPLUG_DEBOUNCE_MS
  assert.equal(await randr_rescan(state, ops), true)
  const added = active_heads(backend).find((head) => head.connectorId === 11)
  assert.ok(added !== undefined, 'the hotplugged head was enabled')
  assert.equal(added.modeSet, false, 'the hotplugged head waits for its first composed frame')
  assert.equal(calls.set.length, 0, 'neither head committed a zeroed buffer')
  const frame = [{ x: 0, y: 0, width: 3840, height: 1080 }]
  assert.equal(await compose_and_present_heads(state, frame, compose_damage), null)
  const fbId = added.exportFbs[added.pendingFlip.index]
  assert.equal(await flush_head_renders(state), null)
  assert.equal(added.modeSet, true)
  assert.equal(added.firstFrame, false)
  assert.equal(added.kms.fbId, fbId)
  assert.equal(calls.set.length, 2, 'the hotplugged head committed its first composed frame')
  const commit = calls.set.find((entry) => entry.crtcId === added.drmCrtcId)
  assert.equal(commit.crtcId, added.drmCrtcId)
  assert.equal(commit.fbId, fbId)
  assert.equal(commit.mode.name, added.mode.name)
})
