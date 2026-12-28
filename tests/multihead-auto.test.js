// multihead-auto — auto-disable on disconnect, primary promotion, last-head
// survival, pending flip cancellation and leak-free replug cycles.

import { assert, test } from 'test:runner'
import { DRM_EVENT_FLIP_COMPLETE, DRM_EVENT_HOTPLUG } from '../src/backend/drm_common.js'
import { route_drm_event } from '../src/backend/drm-drain.js'
import { randr_configure, randr_rescan } from '../src/backend/modeset.js'
import { active_heads, multihead_guard } from '../src/backend/head-model.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { HOTPLUG_DEBOUNCE_MS } from '../src/backend/hotplug.js'
import { change_of, connector, makeCard, mode, setup, target_of, watch_events } from './fixtures/multihead-harness.js'

const hotplug = (state, cardIndex, now) =>
  route_drm_event(state, { type: DRM_EVENT_HOTPLUG, cardIndex }, { now: () => now })

const enable = async (state, ops, connectorId, options = {}) => {
  const target = target_of(state, connectorId)
  const chosen = options.mode ?? target.modes[0]
  const result = await randr_configure(
    state,
    change_of(target, {
      x: options.x ?? 0,
      y: options.y ?? 0,
      primary: options.primary === true,
      mode: chosen,
    }),
    ops,
  )
  assert.equal(result.ok, true, `enable ${connectorId}`)
}

const rescan_at = async (state, ops, time) => {
  ops.now = () => time
  return randr_rescan(state, ops)
}

const capture_errors = async (body) => {
  const errors = []
  const original = console.error
  console.error = (...args) => errors.push(args.join(' '))
  try {
    await body()
  } finally {
    console.error = original
  }
  return errors
}

await test('disconnecting a non-primary head releases its CRTC, buffers and pending presents', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1, dp2] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  const [headA, headB] = active_heads(backend)
  const headBImages = headB.exportImages
  const headBFbs = [...headB.exportFbs]
  const headBModeId = headB.modeId
  const headAImages = headA.exportImages
  const headAFb = headA.kms.fbId
  const token = { pending: new Set([headB]), finished: false }
  const done = []
  state.flipDone = (target, key, msc, ust) => done.push({ target, key, msc, ust })
  headB.frameKey = token
  const rect = { x: 0, y: 0, width: 20, height: 10 }
  headB.pendingFlip = { index: 1, local: [rect], blit: [rect] }
  headB.flipPending = true
  backend.headRenderPending = true
  state.input.pointer = { x: 2500, y: 500 }
  const watch = watch_events(state)
  state.time = 777
  hooks.drm = { ...card.drm, connectors: [dp1] }
  hotplug(state, 0, 6000)
  assert.equal(await rescan_at(state, ops, 6000 + HOTPLUG_DEBOUNCE_MS), true)

  assert.equal(token.finished, true, 'the present token was completed')
  assert.equal(done.length, 1)
  assert.equal(done[0].key, token)
  assert.equal(headB.pendingFlip, null)
  assert.equal(headB.flipPending, false)
  assert.equal(headB.frameKey, null)
  assert.equal(backend.heads.length, 1, 'the removed head is gone, not left inactive')
  assert.equal(backend.heads.includes(headB), false)
  assert.equal(active_heads(backend).length, 1)
  assert.equal(calls.disable.at(-1).crtcId, 41)
  assert.deepEqual(calls.disable.at(-1).connectors, [11])
  assert.ok(calls.disposes.some((entry) => entry.fbs.some((fb) => headBFbs.includes(fb))), 'scanout targets released')
  assert.ok(calls.disposes.some((entry) => entry.images === headBImages))
  assert.ok(calls.modesDestroyed.includes(headBModeId), 'the removed mode blob was destroyed')
  assert.equal(headB.exportImages, null)
  assert.equal(headB.exportFbs, null)
  assert.equal(headB.scanoutImage, null)
  assert.equal(headB.modeId, 0)
  assert.equal(headA.active, true, 'the remaining head is uninterrupted')
  assert.equal(headA.exportImages, headAImages)
  assert.equal(headA.kms.fbId, headAFb)
  assert.equal(headA.mode.name, '1920x1080')
  assert.equal(state.screen.width, 1920)
  assert.equal(state.screen.height, 1080)
  assert.equal(state.resources.get(ROOT_WINDOW).width, 1920)
  assert.equal(state.input.evdev[0].width, 1920)
  assert.equal(state.input.evdev[0].height, 1080)
  assert.equal(state.input.pointer.x, 1919, 'the pointer is clamped into the shrunken root')
  assert.equal(backend.layoutOrigin.x, 0)
  assert.equal(backend.layoutOrigin.y, 0)
  assert.equal(backend.multihead, false, 'one head returns to the single-head path')
  assert.equal(multihead_guard(backend), false)
  assert.ok(
    backend.residualDamage.some((box) => box.width === 1920 && box.height === 1080),
    'the remaining head full box is damaged',
  )
  const events = watch.drain()
  const output = events.find((event) => event.kind === 'OutputChange' && event.output === 11)
  assert.ok(output !== undefined, 'OutputChange for the removed output')
  assert.equal(output.connection, 1, 'reported as disconnected')
  assert.equal(output.crtc, 0)
  assert.equal(output.mode, 0)
  const crtc = events.find((event) => event.kind === 'CrtcChange' && event.crtc === 41)
  assert.ok(crtc !== undefined, 'CrtcChange for the disabled CRTC')
  assert.equal(crtc.mode, 0)
  assert.equal(crtc.width, 0)
  assert.equal(crtc.height, 0)
  const screen = events.find((event) => event.kind === 'ScreenChange')
  assert.equal(screen.width, 1920)
  assert.equal(screen.height, 1080)
  assert.ok(events.some((event) => event.kind === 'ResourceChange'))
  const flip = { type: DRM_EVENT_FLIP_COMPLETE, cardIndex: 0, crtcId: 40, tvSec: 1, tvUsec: 1000, frame: 11 }
  assert.equal(route_drm_event(state, flip), true, 'the remaining head still completes flips')
  assert.equal(headA.flipCount, 1)
  assert.equal(route_drm_event(state, { ...flip, crtcId: 41 }), false, 'the removed CRTC is ignored')
})

await test('removing the primary promotes the remaining head and resets the canonical anchor', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1, dp2] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  backend.lastFlip = { msc: 500, ust: 1234 }
  const watch = watch_events(state)
  const gone = { ...dp1, connected: false }
  hooks.drm = { ...card.drm, connectors: [gone, dp2] }
  hotplug(state, 0, 7000)
  assert.equal(await rescan_at(state, ops, 7000 + HOTPLUG_DEBOUNCE_MS), true)

  const heads = active_heads(backend)
  assert.equal(heads.length, 1)
  const kept = heads[0]
  assert.equal(kept.connectorId, 11)
  assert.equal(kept.primary, true, 'the remaining head became primary')
  assert.equal(state.randrPrimary, 11)
  assert.equal(kept.x, 0, 'the layout re-origins around the remaining head')
  assert.equal(kept.y, 0)
  assert.equal(backend.lastFlip, null, 'the stale clock anchor was cleared')
  assert.equal(state.screen.width, 1920)
  assert.equal(state.screen.height, 1080)
  assert.equal(calls.disable.at(-1).crtcId, 40)
  assert.equal(target_of(state, 10).connected, false)
  assert.equal(target_of(state, 10).active, false)
  assert.equal(target_of(state, 11).primary, true)
  assert.equal(target_of(state, 11).x, 0)
  assert.equal(target_of(state, 11).active, true)
  const events = watch.drain()
  const removed = events.find((event) => event.kind === 'OutputChange' && event.output === 10)
  assert.ok(removed !== undefined)
  assert.equal(removed.connection, 1)
  const primary = events.find((event) => event.kind === 'OutputChange' && event.output === 11)
  assert.ok(primary !== undefined)
  assert.equal(primary.connection, 0)
  assert.notEqual(primary.crtc, 0)
  const screen = events.find((event) => event.kind === 'ScreenChange')
  assert.equal(screen.width, 1920)
})

await test('disconnecting every head keeps the server alive and a replug restores a single head', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1, dp2] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  state.input.pointer = { x: 1500, y: 600 }
  const watch = watch_events(state)
  hooks.drm = { ...card.drm, connectors: [] }
  hotplug(state, 0, 8000)
  const errors = await capture_errors(async () => {
    assert.equal(await rescan_at(state, ops, 8000 + HOTPLUG_DEBOUNCE_MS), true)
  })
  assert.equal(active_heads(backend).length, 0)
  assert.equal(backend.heads.length, 0)
  assert.equal(state.randrPrimary, 0)
  assert.equal(state.screen.width, 1, 'zero heads keep a minimal 1x1 screen')
  assert.equal(state.screen.height, 1)
  assert.equal(state.resources.get(ROOT_WINDOW).width, 1)
  assert.equal(state.input.evdev[0].width, 1)
  assert.equal(state.input.pointer.x, 0)
  assert.equal(state.input.pointer.y, 0)
  assert.equal(calls.disable.length, 2, 'both CRTCs were disabled')
  assert.equal(calls.disposes.length, 2, 'both heads released their targets')
  assert.ok(errors.some((line) => line.includes('no active heads')), 'the zero-head state was logged')
  const goneEvents = watch.drain()
  assert.equal(goneEvents.filter((event) => event.kind === 'OutputChange').length, 2)
  assert.equal(goneEvents.filter((event) => event.kind === 'CrtcChange').length, 2)
  const goneScreen = goneEvents.find((event) => event.kind === 'ScreenChange')
  assert.equal(goneScreen.width, 1)
  assert.equal(goneScreen.height, 1)

  hooks.drm = { ...card.drm, connectors: [dp2] }
  hotplug(state, 0, 9000)
  assert.equal(await rescan_at(state, ops, 9000 + HOTPLUG_DEBOUNCE_MS), true)
  const heads = active_heads(backend)
  assert.equal(heads.length, 1)
  const revived = heads[0]
  assert.equal(revived.connectorId, 11)
  assert.equal(revived.primary, true)
  assert.equal(state.randrPrimary, 11)
  assert.equal(revived.width, 1920)
  assert.equal(state.screen.width, 1920)
  assert.equal(state.screen.height, 1080)
  assert.equal(backend.multihead, false)
  assert.equal(target_of(state, 11).active, true)
  const backEvents = watch.drain()
  assert.ok(backEvents.some((event) => event.kind === 'OutputChange' && event.output === 11 && event.connection === 0))
})

await test('repeated unplug and replug cycles leak no scanout targets, mode blobs or heads', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [dp1] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  let time = 10000
  const cycle = async (connectors) => {
    hooks.drm = { ...card.drm, connectors }
    hotplug(state, 0, time)
    assert.equal(await rescan_at(state, ops, time + HOTPLUG_DEBOUNCE_MS), true)
    time += 2000
  }
  for (let round = 0; round < 3; round++) {
    await cycle([])
    assert.equal(active_heads(backend).length, 0, 'unplugged cycle leaves no head')
    assert.equal(backend.heads.length, 0)
    await cycle([dp1])
    assert.equal(active_heads(backend).length, 1, 'replugged cycle enables one head')
  }
  const dp2 = connector(12, 'DP-2', [mode('1920x1080', 1920, 1080)])
  await cycle([dp2])
  const heads = active_heads(backend)
  assert.equal(heads.length, 1)
  assert.equal(heads[0].connectorId, 12, 'a different connector id replaces the old head')
  assert.equal(heads[0].name, 'DP-2')
  assert.equal(heads[0].id, 12)
  assert.equal(backend.heads.some((head) => head.connectorId === 10), false, 'no stale old head remains')
  assert.equal(target_of(state, 10), null, 'the old connector left the output table')
  assert.equal(target_of(state, 12).active, true)
  const allocated = calls.allocs.flatMap((entry) => entry.fbs)
  const disposed = calls.disposes.flatMap((entry) => entry.fbs)
  const active = active_heads(backend).flatMap((head) => head.exportFbs ?? [])
  assert.equal(disposed.length + active.length, allocated.length, 'every scanout fb is either live or released')
  assert.equal(allocated.length, calls.allocs.length * 3)
  const activeModes = active_heads(backend).filter((head) => head.modeId > 0).length
  assert.equal(calls.modesDestroyed.length, calls.modes.length - activeModes, 'every replaced mode blob was destroyed')
  assert.equal(calls.disable.length, 4, 'each removal disabled its CRTC')
})

await test('a connector that changes name on replug is reset as a fresh head', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [dp1] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  const oldHead = active_heads(backend)[0]
  const sets = calls.set.length
  const watch = watch_events(state)
  hooks.drm = { ...card.drm, connectors: [{ ...dp1, name: 'DP-2' }] }
  hotplug(state, 0, 16000)
  assert.equal(await rescan_at(state, ops, 16000 + HOTPLUG_DEBOUNCE_MS), true)
  const heads = active_heads(backend)
  assert.equal(heads.length, 1)
  const fresh = heads[0]
  assert.notEqual(fresh, oldHead, 'the old head record was replaced')
  assert.equal(fresh.name, 'DP-2')
  assert.equal(fresh.connectorId, 10)
  assert.equal(backend.heads.length, 1, 'no stale old head remains')
  assert.equal(calls.disable.at(-1).crtcId, 40, 'the old CRTC was disabled before the new head')
  assert.equal(calls.set.length, sets, 'the deferred CRTC waits for the first composed frame')
  assert.equal(fresh.modeSet, false, 'the fresh head has not committed a CRTC')
  const events = watch.drain()
  const changes = events.filter((event) => event.kind === 'OutputChange' && event.output === 10)
  assert.equal(changes.length, 2, 'remove and add events are both emitted for the replug')
  assert.equal(changes.some((event) => event.connection === 1), true)
  assert.equal(changes.some((event) => event.connection === 0 && event.crtc === 40), true)
})

await test('connect/disconnect flapping inside one debounce window never churns the head', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [dp1] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  const head = active_heads(backend)[0]
  const images = head.exportImages
  const disables = calls.disable.length
  const disposes = calls.disposes.length
  hooks.drm = { ...card.drm, connectors: [] }
  hotplug(state, 0, 15000)
  hooks.drm = { ...card.drm, connectors: [dp1] }
  hotplug(state, 0, 15020)
  assert.equal(backend.hotplugSchedule.size, 1, 'both events coalesce on the card')
  assert.equal(backend.hotplugSchedule.get(0).dueAt, 15020 + HOTPLUG_DEBOUNCE_MS)
  assert.equal(await rescan_at(state, ops, 15020 + HOTPLUG_DEBOUNCE_MS), false)
  assert.equal(active_heads(backend).length, 1)
  assert.equal(active_heads(backend)[0], head)
  assert.equal(head.exportImages, images, 'the head was not torn down by the flap')
  assert.equal(calls.disable.length, disables)
  assert.equal(calls.disposes.length, disposes)
  assert.equal(await rescan_at(state, ops, 15020 + HOTPLUG_DEBOUNCE_MS + 350), false)
  assert.equal(active_heads(backend)[0], head)
  assert.equal(backend.hotplugSchedule.size, 0)
})

await test('an output disabled through RandR stays off across a rescan and can be re-enabled', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const dp2 = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  const card = makeCard({ connectors: [dp1, dp2] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  const target = target_of(state, 11)
  const off = await randr_configure(state, {
    ...change_of(target, { off: true }),
    mode: null,
    modeId: 0,
    outputIds: [],
  }, ops)
  assert.equal(off.ok, true)
  assert.equal(active_heads(backend).length, 1)
  hooks.drm = card.drm
  const setsBefore = calls.set.length
  state.randrRescanAt = 0
  assert.equal(await rescan_at(state, ops, 20000), false, 'nothing auto-re-enables')
  assert.equal(active_heads(backend).length, 1)
  assert.equal(calls.set.length, setsBefore)
  assert.equal(target_of(state, 11).active, false)
  await enable(state, ops, 11, { x: 1920 })
  assert.equal(active_heads(backend).length, 2, 'RandR re-enable still works')
  assert.equal(target_of(state, 11).active, true)
})

await test('config.mode applies only to the configured primary output on auto-enable', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)], { crtcId: 40 })
  const card = makeCard({ connectors: [dp1] })
  const { state, backend, ops, hooks } = setup({ cards: [card], config: { mode: '1280x720' } })
  backend.configOutput = 'DP-1'
  backend.configMode = '1280x720'
  await enable(state, ops, 10, { x: 0, primary: true, mode: dp1.modes[1] })
  assert.equal(active_heads(backend)[0].mode.name, '1280x720')
  const other = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)])
  hooks.drm = { ...card.drm, connectors: [dp1, other] }
  hotplug(state, 0, 21000)
  assert.equal(await rescan_at(state, ops, 21000 + HOTPLUG_DEBOUNCE_MS), true)
  const added = active_heads(backend).find((head) => head.connectorId === 11)
  assert.equal(added.mode.name, '1920x1080', 'another output ignores config.mode and takes its preferred mode')
  const replug = connector(12, 'DP-1', [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)])
  hooks.drm = { ...card.drm, connectors: [other, replug] }
  hotplug(state, 0, 23000)
  assert.equal(await rescan_at(state, ops, 23000 + HOTPLUG_DEBOUNCE_MS), true)
  const configured = active_heads(backend).find((head) => head.connectorId === 12)
  assert.equal(configured.name, 'DP-1')
  assert.equal(configured.mode.name, '1280x720', 'the configured output keeps its config.mode override')
})
