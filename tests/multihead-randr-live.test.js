// multihead-randr-live — the xrandr multi-output sequence over live heads,
// configure/rescan serialization, SetScreenSize bounds and primary updates.

import { assert, test } from 'test:runner'
import { randr_configure, randr_primary, randr_rescan, randr_resize } from '../src/backend/modeset.js'
import { active_heads } from '../src/backend/head-model.js'
import { relayout_screen } from '../src/backend/head-layout.js'
import { ROOT_WINDOW } from '../src/server/state.js'
import { RANDR } from 'rt:x11/server/protocol/randr.js'
import { receive, take_output } from '../src/server/connection.js'
import { request, u16, u32 } from './wire.js'
import { change_of, connector, makeCard, mode, setup, target_of, watch_events } from './fixtures/multihead-harness.js'

const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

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
  assert.equal(result.ok, true, `enable ${connectorId}: ${result.status}`)
  return target
}

const three_connectors = () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)], { crtcId: 40 })
  const hdmi = connector(11, 'HDMI-A-0', [mode('1920x1080', 1920, 1080), mode('1680x1050', 1680, 1050)])
  const dp2 = connector(12, 'DP-2', [mode('1680x1050', 1680, 1050), mode('1280x720', 1280, 720)])
  return makeCard({ connectors: [dp1, hdmi, dp2] })
}

await test('the xrandr enable, move, mode, off, re-enable and primary sequence tracks live heads', async () => {
  const card = three_connectors()
  const { state, backend, ops, calls } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  await enable(state, ops, 12, { x: 3840 })
  assert.equal(active_heads(backend).length, 3)
  assert.equal(state.screen.width, 5520)
  assert.equal(backend.rootImage.width, 5520)

  const sets = calls.set.length
  const moved = await randr_configure(
    state,
    change_of(target_of(state, 11), {
      x: 2000,
      y: 0,
      mode: target_of(state, 11).modes[0],
    }),
    ops,
  )
  assert.equal(moved.ok, true)
  assert.equal(calls.set.length, sets, 'a move never reprograms the CRTC')
  assert.equal(active_heads(backend).find((head) => head.connectorId === 11).x, 2000)
  assert.equal(target_of(state, 11).x, 2000)
  const back = await randr_configure(
    state,
    change_of(target_of(state, 11), {
      x: 1920,
      y: 0,
      mode: target_of(state, 11).modes[0],
    }),
    ops,
  )
  assert.equal(back.ok, true)

  const changed = await randr_configure(
    state,
    change_of(target_of(state, 12), {
      x: 3840,
      y: 0,
      mode: target_of(state, 12).modes[1],
    }),
    ops,
  )
  assert.equal(changed.ok, true)
  const right = active_heads(backend).find((head) => head.connectorId === 12)
  assert.equal(right.mode.name, '1280x720')
  assert.equal(state.screen.width, 5120, 'the root follows the new right edge')

  const off = await randr_configure(state, {
    ...change_of(target_of(state, 11), { off: true }),
    mode: null,
    modeId: 0,
    outputIds: [],
  }, ops)
  assert.equal(off.ok, true)
  assert.equal(active_heads(backend).length, 2)
  assert.equal(active_heads(backend).some((head) => head.connectorId === 11), false, 'only the target disappeared')
  assert.equal(calls.disable.at(-1).crtcId, 41)
  assert.equal(state.screen.width, 5120, 'the remaining right edge keeps the root width')

  const reenabled = await randr_configure(
    state,
    change_of(target_of(state, 11), {
      x: 1920,
      y: 0,
      mode: target_of(state, 11).modes[0],
    }),
    ops,
  )
  assert.equal(reenabled.ok, true)
  assert.equal(active_heads(backend).length, 3)
  assert.equal(state.screen.width, 5120, 'the right head keeps its reduced mode width')

  const primary = await randr_configure(
    state,
    change_of(target_of(state, 11), {
      x: 1920,
      y: 0,
      primary: true,
      mode: target_of(state, 11).modes[0],
    }),
    ops,
  )
  assert.equal(primary.ok, true)
  assert.equal(state.randrPrimary, 11)
  assert.equal(active_heads(backend).find((head) => head.connectorId === 11).primary, true)
  assert.equal(active_heads(backend).find((head) => head.connectorId === 10).primary, false)
  randr_primary(state, 10)
  assert.equal(state.randrPrimary, 10, 'the primary hook moves it back')
  assert.equal(active_heads(backend).find((head) => head.connectorId === 10).primary, true)
  assert.equal(target_of(state, 10).primary, true)
})

await test('configuration and rescan serialize instead of interleaving', async () => {
  const dp1 = connector(10, 'DP-1', [mode('1920x1080', 1920, 1080), mode('1280x720', 1280, 720)], { crtcId: 40 })
  const card = makeCard({ connectors: [dp1] })
  const { state, backend, ops, hooks } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  hooks.drm = card.drm
  const order = []
  const gate = Promise.withResolvers()
  ops.refresh_drm = async (drm) => {
    order.push('refresh:start')
    await gate.promise
    order.push('refresh:end')
    return drm
  }
  const originalSet = ops.set_crtc
  ops.set_crtc = async (fd, spec) => {
    order.push('set:start')
    const result = await originalSet(fd, spec)
    order.push('set:end')
    return result
  }
  state.randrRescanAt = undefined
  const rescan = randr_rescan(state, ops)
  await settle()
  assert.deepEqual(order, ['refresh:start'], 'the rescan started and holds the lock')
  const target = target_of(state, 10)
  const configure = randr_configure(
    state,
    change_of(target, {
      x: 0,
      y: 0,
      primary: true,
      mode: target.modes[1],
    }),
    ops,
  )
  await settle()
  assert.deepEqual(order, ['refresh:start'], 'configure waits for the rescan to finish')
  gate.resolve()
  const [rescanResult, configureResult] = await Promise.all([rescan, configure])
  assert.equal(typeof rescanResult, 'boolean')
  assert.equal(configureResult.ok, true)
  assert.deepEqual(order, ['refresh:start', 'refresh:end', 'set:start', 'set:end'])

  const gate2 = Promise.withResolvers()
  order.length = 0
  ops.refresh_drm = async (drm) => {
    order.push('refresh')
    return drm
  }
  ops.set_crtc = async (fd, spec) => {
    order.push('set:start')
    await gate2.promise
    const result = await originalSet(fd, spec)
    order.push('set:end')
    return result
  }
  state.randrRescanAt = undefined
  const configure2 = randr_configure(
    state,
    change_of(target_of(state, 10), {
      x: 0,
      y: 0,
      primary: true,
      mode: target_of(state, 10).modes[0],
    }),
    ops,
  )
  await settle()
  assert.deepEqual(order, ['set:start'], 'configure holds the lock during its commit')
  const rescan2 = randr_rescan(state, ops)
  await settle()
  assert.deepEqual(order, ['set:start'], 'rescan waits for the configure to finish')
  gate2.resolve()
  const [configureResult2, rescanResult2] = await Promise.all([configure2, rescan2])
  assert.equal(configureResult2.ok, true)
  assert.equal(typeof rescanResult2, 'boolean')
  assert.deepEqual(order, ['set:start', 'set:end', 'refresh'])
  assert.equal(active_heads(backend).length, 1)
})

await test('SetScreenSize clamps to the active layout and can grow the root', async () => {
  const card = three_connectors()
  const { state, backend, ops } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  assert.equal(state.screen.width, 3840)
  assert.equal(state.screen.height, 1080)
  assert.equal(
    randr_resize(state, { width: 2560, height: 720, mmWidth: 700, mmHeight: 200 }),
    false,
    'the request cannot shrink below the active outputs',
  )
  assert.equal(state.screen.width, 3840)
  assert.equal(state.screen.height, 1080)
  assert.equal(randr_resize(state, { width: 5120, height: 1440, mmWidth: 1355, mmHeight: 381 }), true)
  assert.equal(state.screen.width, 5120)
  assert.equal(state.screen.height, 1440)
  assert.equal(state.screen.mmWidth, 1355)
  assert.equal(state.screen.mmHeight, 381)
  assert.equal(state.resources.get(ROOT_WINDOW).width, 5120)
  assert.equal(state.resources.get(ROOT_WINDOW).height, 1440)
  assert.equal(state.input.evdev[0].width, 5120)
  assert.equal(backend.wallpaperDirty, true)
  assert.ok(backend.residualDamage.some((box) => box.width === 5120 && box.height === 1440))
  relayout_screen(state)
  assert.equal(state.screen.width, 3840, 'the next layout recompute restores the driven size')
  assert.equal(state.screen.height, 1080)
})

await test('SetScreenSize and SetOutputPrimary protocol requests reach the live backend', async () => {
  const card = three_connectors()
  const { state, backend, ops } = setup({ cards: [card] })
  await enable(state, ops, 10, { x: 0, primary: true })
  await enable(state, ops, 11, { x: 1920 })
  const watch = watch_events(state)
  state.time = 9000
  const major = state.byName.get('RANDR').major
  receive(
    state,
    watch.client,
    request(major, RANDR.SetScreenSize, [...u32(ROOT_WINDOW), ...u16(2560), ...u16(720), ...u32(0), ...u32(0)]),
  )
  assert.equal(take_output(watch.client), null, 'SetScreenSize has no reply')
  assert.equal(state.screen.width, 3840, 'the live layout floor wins')
  receive(
    state,
    watch.client,
    request(major, RANDR.SetScreenSize, [...u32(ROOT_WINDOW), ...u16(5120), ...u16(1440), ...u32(1355), ...u32(381)]),
  )
  assert.equal(state.screen.width, 5120)
  assert.equal(state.screen.height, 1440)
  assert.equal(state.randrConfigTime, 9000, 'the config timestamp moved')
  const resized = watch.drain()
  const screen = resized.find((event) => event.kind === 'ScreenChange')
  assert.ok(screen !== undefined, 'SetScreenSize emitted ScreenChangeNotify')
  assert.equal(screen.width, 5120)
  assert.equal(screen.height, 1440)
  receive(state, watch.client, request(major, RANDR.SetOutputPrimary, [...u32(ROOT_WINDOW), ...u32(11)]))
  assert.equal(state.randrPrimary, 11)
  assert.equal(active_heads(backend).find((head) => head.connectorId === 11).primary, true)
  assert.equal(active_heads(backend).find((head) => head.connectorId === 10).primary, false)
  const primaryEvents = watch.drain()
  assert.ok(primaryEvents.some((event) => event.kind === 'ScreenChange'), 'SetOutputPrimary emitted ScreenChangeNotify')
})
