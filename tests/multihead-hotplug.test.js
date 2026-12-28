// multihead-hotplug — debounced hotplug scheduling, auto-enable of new heads,
// failure rollback, delayed EDID retry and per-card error isolation.

import { assert, test } from 'test:runner'
import { DRM_EVENT_HOTPLUG } from '../src/backend/drm_common.js'
import { drain_drm, route_drm_event } from '../src/backend/drm-drain.js'
import { due_hotplug, HOTPLUG_DEBOUNCE_MS, HOTPLUG_RETRY_MS, rescan_wait } from '../src/backend/hotplug.js'
import { kms_timeout } from '../src/backend/kms-timeout.js'
import { randr_configure, randr_rescan } from '../src/backend/modeset.js'
import { active_heads } from '../src/backend/head-model.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { change_of, connector, makeCard, mode, setup, target_of, watch_events } from './fixtures/multihead-harness.js'

const hotplug = (state, cardIndex, now) =>
  route_drm_event(state, { type: DRM_EVENT_HOTPLUG, cardIndex }, { now: () => now })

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

const configure_one = async (state, ops, connectorId) => {
  const target = target_of(state, connectorId)
  const result = await randr_configure(
    state,
    change_of(target, {
      x: 0,
      y: 0,
      primary: true,
      mode: target.modes[0],
    }),
    ops,
  )
  assert.equal(result.ok, true, 'initial head enabled')
}

await test('hotplug events debounce per card, schedule one retry and wake the poll timeout', async () => {
  const card = makeCard({
    connectors: [connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })],
  })
  const { state, backend, ops, hooks } = setup({ cards: [card] })
  let refreshes = 0
  hooks.refresh_drm = async (drm) => {
    refreshes += 1
    return hooks.drm ?? drm
  }
  hooks.drm = card.drm
  hotplug(state, 0, 1000)
  assert.equal(backend.hotplugSchedule.get(0).dueAt, 1000 + HOTPLUG_DEBOUNCE_MS)
  assert.equal(rescan_wait(state, 1001), HOTPLUG_DEBOUNCE_MS - 1, 'the loop wakes at the debounce deadline')
  assert.equal(kms_timeout(state, 1001), HOTPLUG_DEBOUNCE_MS - 1, 'the poll timeout includes the hotplug deadline')
  hotplug(state, 0, 1020)
  assert.equal(backend.hotplugSchedule.size, 1, 'events coalesce per card')
  assert.equal(
    backend.hotplugSchedule.get(0).dueAt,
    1020 + HOTPLUG_DEBOUNCE_MS,
    'the debounce slides with the latest event',
  )
  assert.deepEqual(due_hotplug(backend, 1099), [])
  assert.deepEqual(due_hotplug(backend, 1100), [{ cardIndex: 0, kind: 'debounce' }])
  ops.now = () => 1100
  await randr_rescan(state, ops)
  assert.equal(refreshes, 1, 'the debounced rescan refreshed the card')
  const entry = backend.hotplugSchedule.get(0)
  assert.equal(entry.dueAt, null)
  assert.equal(entry.retryAt, 1100 + HOTPLUG_RETRY_MS, 'one settle retry is scheduled')
  ops.now = () => 1200
  assert.equal(await randr_rescan(state, ops), false, 'nothing runs before the retry is due')
  assert.equal(refreshes, 1)
  ops.now = () => 1100 + HOTPLUG_RETRY_MS
  await randr_rescan(state, ops)
  assert.equal(refreshes, 2, 'the retry refreshed the card once more')
  assert.equal(backend.hotplugSchedule.size, 0, 'the retry clears the schedule')
  ops.now = () => 1100 + HOTPLUG_RETRY_MS + 1
  assert.equal(await randr_rescan(state, ops), false, 'the five-second fallback waits for its timer')
  assert.equal(refreshes, 2)
  assert.equal(rescan_wait(state, 1100 + HOTPLUG_RETRY_MS), 5000, 'the poll wakes for the fallback timer too')
  ops.now = () => 1100 + HOTPLUG_RETRY_MS + 5000
  await randr_rescan(state, ops)
  assert.equal(refreshes, 3, 'the five-second fallback still rescans')
})

await test('a newly connected connector auto-enables at its preferred mode right of the layout', async () => {
  const first = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [first] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await configure_one(state, ops, 10)
  const before = active_heads(backend)[0]
  const beforeImages = before.exportImages
  const second = connector(11, 'DP-2', [
    mode('3840x2160', 3840, 2160),
    { ...mode('2560x1440', 2560, 1440), type: 8 },
  ])
  hooks.drm = { ...card.drm, connectors: [first, second] }
  const watch = watch_events(state)
  state.time = 4321
  await drain_drm(state, {
    now: () => 2000,
    read: async () => [{ type: DRM_EVENT_HOTPLUG, cardIndex: 0 }],
  })
  assert.equal(backend.hotplugEvents.length, 1)
  ops.now = () => 2000 + HOTPLUG_DEBOUNCE_MS
  assert.equal(await randr_rescan(state, ops), true)

  const heads = active_heads(backend)
  assert.equal(heads.length, 2, 'both heads are active')
  const added = heads.find((head) => head.connectorId === 11)
  assert.ok(added !== undefined, 'the new head exists')
  assert.equal(added.name, 'DP-2')
  assert.equal(added.mode.name, '2560x1440', 'PREFERRED mode wins over the larger mode')
  assert.equal(added.width, 2560)
  assert.equal(added.height, 1440)
  assert.equal(added.x, 1920, 'placed right of the existing layout')
  assert.equal(added.y, 0)
  assert.equal(added.primary, false)
  assert.equal(state.randrPrimary, 10, 'the primary output did not change')
  assert.equal(before.exportImages, beforeImages, 'the existing head kept its buffers')
  assert.equal(calls.set.length, 0, 'no CRTC is committed before the first composed frame')
  assert.equal(added.drmCrtcId, 41, 'the free CRTC was used')
  assert.equal(added.connectorId, 11)
  assert.equal(added.mode.name, '2560x1440')
  assert.equal(added.modeSet, false, 'the new head waits for its first composed frame')
  assert.equal(added.kms.fbId, added.exportFbs[0])
  assert.equal(calls.allocs.at(-1).width, 2560)
  assert.equal(calls.allocs.at(-1).height, 1440)
  assert.ok(calls.modes.includes('2560x1440'))
  assert.equal(state.screen.width, 4480)
  assert.equal(state.screen.height, 1440)
  assert.equal(state.resources.get(ROOT_WINDOW).width, 4480)
  assert.equal(state.resources.get(ROOT_WINDOW).height, 1440)
  assert.equal(state.input.evdev[0].width, 4480)
  assert.equal(state.input.evdev[0].height, 1440)
  assert.equal(backend.wallpaperDirty, true, 'the wallpaper cache was invalidated')
  assert.ok(
    backend.residualDamage.some((box) => box.x === 1920 && box.y === 0 && box.width === 2560 && box.height === 1440),
    'the new head full box is damaged',
  )
  assert.equal(state.randrConfigTime, 4321, 'the config timestamp advanced')
  const record = target_of(state, 11)
  assert.equal(record.active, true)
  assert.equal(record.x, 1920)
  assert.equal(record.mode.name, '2560x1440')
  const emitted = watch.drain()
  const output = emitted.find((event) => event.kind === 'OutputChange' && event.output === 11)
  assert.ok(output !== undefined, 'OutputChange for the new output')
  assert.equal(output.crtc, 41)
  assert.notEqual(output.mode, 0)
  assert.equal(output.connection, 0)
  const crtc = emitted.find((event) => event.kind === 'CrtcChange' && event.crtc === 41)
  assert.ok(crtc !== undefined, 'CrtcChange for the new CRTC')
  assert.equal(crtc.width, 2560)
  assert.equal(crtc.height, 1440)
  assert.ok(emitted.some((event) => event.kind === 'ResourceChange'), 'ResourceChange emitted')
  const screen = emitted.find((event) => event.kind === 'ScreenChange')
  assert.ok(screen !== undefined, 'ScreenChangeNotify emitted')
  assert.equal(screen.width, 4480)
  assert.equal(screen.height, 1440)
})

await test('a failed auto-enable rolls back, keeps existing heads and retries later', async () => {
  const first = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [first] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await configure_one(state, ops, 10)
  const kept = active_heads(backend)[0]
  const keptImages = kept.exportImages
  const beforeAllocs = calls.allocs.length
  const beforeDisposes = calls.disposes.length
  const beforeModes = calls.modesDestroyed.length
  const second = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  hooks.drm = { ...card.drm, connectors: [first, second] }
  hooks.fail_plane = (crtcId) => crtcId === 41
  const errors = await capture_errors(async () => {
    state.randrRescanAt = undefined
    ops.now = () => 5000
    assert.equal(await randr_rescan(state, ops), true)
  })
  assert.equal(active_heads(backend).length, 1, 'the existing head stayed active')
  assert.equal(active_heads(backend)[0], kept)
  assert.equal(kept.exportImages, keptImages, 'the existing head kept its scanout buffers')
  assert.equal(state.screen.width, 1920, 'the root did not change')
  assert.equal(state.screen.height, 1080)
  const failed = target_of(state, 11)
  assert.equal(failed.connected, true, 'the output is still enumerated connected')
  assert.equal(failed.active, false, 'and inactive after the failed enable')
  assert.equal(failed.mode, null)
  assert.equal(calls.allocs.length, beforeAllocs, 'no scanout buffers were allocated for the failed enable')
  assert.equal(calls.disposes.length, beforeDisposes, 'nothing needed releasing')
  assert.equal(calls.modesDestroyed.length, beforeModes, 'no mode blob was created')
  assert.ok(errors.some((line) => line.includes('cannot enable DP-2')), 'the failure was logged')
  assert.equal(errors.filter((line) => line.includes('cannot enable DP-2')).length, 1, 'logged once')
  const moreErrors = await capture_errors(async () => {
    state.randrRescanAt = 0
    assert.equal(await randr_rescan(state, ops), false)
  })
  assert.equal(
    moreErrors.filter((line) => line.includes('cannot enable DP-2')).length,
    0,
    'the same failure is not logged again',
  )
  hooks.fail_plane = null
  state.randrRescanAt = 0
  assert.equal(await randr_rescan(state, ops), true, 'a later rescan retries and succeeds')
  assert.equal(active_heads(backend).length, 2)
  assert.equal(target_of(state, 11).active, true)
})

await test('no free CRTC leaves the output connected inactive and the existing heads intact', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [dp1], crtcs: [40] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await configure_one(state, ops, 10)
  const extra = connector(11, 'DP-2', [mode('1920x1080', 1920, 1080)])
  hooks.drm = { ...card.drm, connectors: [dp1, extra] }
  const errors = await capture_errors(async () => {
    hotplug(state, 0, 4500)
    ops.now = () => 4500 + HOTPLUG_DEBOUNCE_MS
    assert.equal(await randr_rescan(state, ops), true)
  })
  assert.equal(active_heads(backend).length, 1, 'the existing head was untouched')
  assert.equal(active_heads(backend)[0].connectorId, 10)
  assert.equal(target_of(state, 11).connected, true)
  assert.equal(target_of(state, 11).active, false, 'no CRTC means the output stays inactive')
  assert.equal(calls.allocs.length, 1, 'nothing was allocated for the failed output')
  assert.ok(errors.some((line) => line.includes('no free CRTC')))
})

await test('a connector with no modes waits for the retry once modes appear', async () => {
  const first = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })
  const card = makeCard({ connectors: [first] })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card] })
  await configure_one(state, ops, 10)
  const beforeAllocs = calls.allocs.length
  hooks.drm = { ...card.drm, connectors: [first, connector(11, 'DP-2', [])] }
  hotplug(state, 0, 3000)
  ops.now = () => 3000 + HOTPLUG_DEBOUNCE_MS
  assert.equal(await randr_rescan(state, ops), true)
  assert.equal(active_heads(backend).length, 1, 'no head without a sized mode')
  assert.equal(calls.allocs.length, beforeAllocs, 'no scanout was allocated')
  const record = target_of(state, 11)
  assert.equal(record.connected, true)
  assert.equal(record.active, false)
  assert.equal(backend.hotplugSchedule.get(0).retryAt, 3000 + HOTPLUG_DEBOUNCE_MS + HOTPLUG_RETRY_MS)
  hooks.drm = {
    ...card.drm,
    connectors: [
      first,
      connector(11, 'DP-2', [
        mode('1280x720', 1280, 720),
        { ...mode('1920x1080', 1920, 1080), type: 8 },
      ]),
    ],
  }
  ops.now = () => 3000 + HOTPLUG_DEBOUNCE_MS + 100
  assert.equal(await randr_rescan(state, ops), false, 'the retry is not due yet')
  ops.now = () => 3000 + HOTPLUG_DEBOUNCE_MS + HOTPLUG_RETRY_MS
  assert.equal(await randr_rescan(state, ops), true)
  const heads = active_heads(backend)
  assert.equal(heads.length, 2, 'the connector enabled once modes appeared')
  const added = heads.find((head) => head.connectorId === 11)
  assert.equal(added.mode.name, '1920x1080', 'the preferred mode was used')
  assert.equal(added.x, 1920)
  assert.equal(target_of(state, 11).active, true)
  assert.equal(backend.hotplugSchedule.size, 0)
})

await test('a wedged secondary card is isolated and never auto-managed', async () => {
  const card0 = makeCard({
    index: 0,
    fd: 5,
    crtcs: [40, 41],
    connectors: [connector(10, 'DP-1', [mode('1920x1080', 1920, 1080)], { crtcId: 40 })],
  })
  const card1 = makeCard({
    index: 1,
    fd: 6,
    crtcs: [50],
    connectors: [connector(20, 'HDMI-A-1', [mode('1280x720', 1280, 720)], { crtcId: 50 })],
  })
  const { state, backend, ops, calls, hooks } = setup({ cards: [card0, card1] })
  await configure_one(state, ops, 10)
  const setBefore = calls.set.length
  const drm0 = {
    ...card0.drm,
    connectors: [
      card0.drm.connectors[0],
      connector(11, 'DP-2', [mode('2560x1440', 2560, 1440)]),
    ],
  }
  const drm1 = {
    ...card1.drm,
    connectors: [
      card1.drm.connectors[0],
      connector(21, 'HDMI-A-2', [mode('1920x1080', 1920, 1080)]),
    ],
  }
  let failCard1 = true
  hooks.refresh_drm = async (drm) => {
    if (drm.fd === 6) return failCard1 ? new Error('card1 wedged') : drm1
    return drm0
  }
  const errors = await capture_errors(async () => {
    hotplug(state, 0, 4000)
    hotplug(state, 1, 4000)
    ops.now = () => 4000 + HOTPLUG_DEBOUNCE_MS
    assert.equal(await randr_rescan(state, ops), true)
  })
  assert.equal(active_heads(backend).length, 2, 'card 0 auto-enabled its new connector')
  assert.ok(active_heads(backend).every((head) => head.cardIndex === 0), 'nothing on card 1 activated')
  assert.equal(target_of(state, 11).active, true)
  assert.ok(errors.some((line) => line.includes('card1')), 'the wedged card error was logged')
  failCard1 = false
  hotplug(state, 1, 5000)
  ops.now = () => 5000 + HOTPLUG_DEBOUNCE_MS
  assert.equal(await randr_rescan(state, ops), true, 'the secondary card enumerates once it recovers')
  const secondary = backend.outputs.find((record) => record.cardIndex === 1 && record.connectorId === 21)
  assert.ok(secondary !== undefined, 'the secondary connector appears in the table')
  assert.equal(secondary.connected, true)
  assert.equal(secondary.active, false, 'a secondary card output is never auto-enabled')
  assert.equal(calls.set.length, setBefore, 'no CRTC is committed before the first composed frame')
  assert.ok(active_heads(backend).every((head) => head.cardIndex === 0))
})
