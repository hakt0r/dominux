// wayland-outputs — head table to wl_output/xdg_output mapping, surface
// enter/leave, per-output scale resolution and logical geometry.

import { assert, test } from 'test:runner'
import { milli_for_output, parse_display, scale_of, write_display } from '../src/display.js'
import { head_outputs, logical_geometry, surface_scale_for, sync_outputs } from '../src/wayland/outputs.js'
import { create_seat } from '../src/wayland/seat.js'
import { clamp_scale, logical_to_pixels, pixels_to_logical, session_scale } from '../src/wayland/scale.js'
import { configure_size, destination_pixels, source_rect, surface_damage_to_buffer } from '../src/wayland/transform.js'

const head = (over = {}) => ({
  name: 'eDP-1',
  outputId: 1,
  active: true,
  primary: false,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  mmWidth: 300,
  mmHeight: 190,
  mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 60 },
  ...over,
})

const state_of = ({ heads, scale = { milli: 1000 }, surfaces = new Map() } = {}) => ({
  backend: { heads },
  screen: { width: 3840, height: 2160 },
  scale,
  waylandSurfaces: surfaces,
})

const recorder = () => {
  const calls = []
  const record = (name) => async (...args) => {
    calls.push([name, ...args])
    return 0
  }
  return {
    calls,
    commands: {
      output_meta: record('output_meta'),
      output_add: record('output_add'),
      output_logical: record('output_logical'),
      output_remove: record('output_remove'),
      output_enter: record('output_enter'),
      output_leave: record('output_leave'),
      surface_scale: record('surface_scale'),
    },
  }
}

const named = (calls, name) => calls.filter(([kind]) => kind === name).map(([, ...args]) => args)

await test('active RandR heads map to per-head outputs with mode, mm and metadata', () => {
  const heads = [
    head({ primary: true }),
    head({
      name: 'DP-1',
      outputId: 2,
      x: 1920,
      width: 2560,
      height: 1440,
      mmWidth: 600,
      mmHeight: 340,
      mode: { hdisplay: 2560, vdisplay: 1440, vrefresh: 144 },
    }),
    head({ name: 'HDMI-A-1', outputId: 3, active: false }),
  ]
  const state = state_of({ heads, scale: { milli: 1000, outputs: { 'DP-1': 1500 }, fallback: 1000 } })
  const records = head_outputs(state)
  assert.equal(records.length, 2, 'inactive heads are omitted')
  const primary = records.find((record) => record.id === 0)
  const secondary = records.find((record) => record.id === 2)
  assert.equal(primary.name, 'eDP-1')
  assert.equal(primary.scale, 1)
  assert.equal(primary.fractionalScale, 120)
  assert.equal(primary.refresh, 60000)
  assert.deepEqual([primary.physicalWidth, primary.physicalHeight], [300, 190])
  assert.equal(secondary.name, 'DP-1')
  assert.equal(secondary.scale, 2, '1.5x integer output scale rounds up')
  assert.equal(secondary.fractionalScale, 180)
  assert.equal(secondary.refresh, 144000)
  assert.equal(secondary.x, 1920)
  assert.equal(secondary.description, 'DP-1 (dominux DP-1)')
})

await test('per-output config uses fallback for unlisted heads and explicit head scale wins', () => {
  const heads = [
    head({ primary: true, name: 'eDP-1' }),
    head({ name: 'DP-1', outputId: 2 }),
    head({ name: 'HDMI-A-1', outputId: 3, fractionalScale: 225 }),
  ]
  const state = state_of({
    heads,
    scale: { milli: 1000, outputs: { 'DP-1': 1250 }, fallback: 1500 },
  })
  const records = head_outputs(state)
  const by_name = Object.fromEntries(records.map((record) => [record.name, record]))
  assert.equal(by_name['eDP-1'].fractionalScale, 180, 'unlisted head takes fallback')
  assert.equal(by_name['DP-1'].fractionalScale, 150, 'listed head takes its milli')
  assert.equal(by_name['HDMI-A-1'].fractionalScale, 225, 'explicit head override beats config')
  assert.equal(by_name['DP-1'].scale, 2)
})

await test('magnify CLIENT_SCALE keeps every head at 1x', () => {
  const state = state_of({
    heads: [head({ primary: true, name: 'DP-1' })],
    scale: { milli: 1000, dpi: 96, at: 0 },
  })
  state.displayScale = { milli: 2000, outputs: { 'DP-1': 2000 }, fallback: 2000 }
  const [record] = head_outputs(state)
  assert.equal(record.fractionalScale, 120)
  assert.equal(record.scale, 1)
})

await test('xdg-output logical geometry scales size and swaps on 90/270 rotation', () => {
  const plain = { x: 1920, y: 0, width: 2560, height: 1440, fractionalScale: 180, transform: 0 }
  assert.deepEqual(logical_geometry(plain), { x: 1280, y: 0, width: 1707, height: 960 })
  const rotated = { x: 0, y: 0, width: 1920, height: 1080, fractionalScale: 120, transform: 1 }
  assert.deepEqual(logical_geometry(rotated), { x: 0, y: 0, width: 1080, height: 1920 })
})

await test('output sync adds, updates and removes heads and their logical geometry', async () => {
  const primary = head({ primary: true })
  const state = state_of({ heads: [primary] })
  const { calls, commands } = recorder()
  await sync_outputs(state, commands)
  assert.deepEqual(named(calls, 'output_add'), [[0, 1920, 1080, 0, 0, 60000, 1, 0]])
  assert.deepEqual(named(calls, 'output_logical'), [[0, 0, 0, 1920, 1080]])
  assert.equal(named(calls, 'output_meta')[0][1], 'eDP-1')
  calls.length = 0
  await sync_outputs(state, commands)
  assert.deepEqual(calls, [], 'an unchanged head table is a no-op')

  const second = head({
    name: 'DP-1',
    outputId: 2,
    x: 1920,
    width: 2560,
    height: 1440,
    mmWidth: 600,
    mmHeight: 340,
    mode: { hdisplay: 2560, vdisplay: 1440, vrefresh: 144 },
  })
  state.backend.heads = [primary, second]
  await sync_outputs(state, commands)
  assert.deepEqual(named(calls, 'output_add')[0], [2, 2560, 1440, 1920, 0, 144000, 1, 0])
  assert.deepEqual(named(calls, 'output_meta')[0].slice(0, 2), [2, 'DP-1'])
  calls.length = 0

  state.backend.heads = [primary, {
    ...second,
    width: 1920,
    height: 1080,
    mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 120 },
  }]
  await sync_outputs(state, commands)
  assert.deepEqual(named(calls, 'output_add'), [[2, 1920, 1080, 1920, 0, 120000, 1, 0]])
  assert.deepEqual(named(calls, 'output_logical'), [[2, 1920, 0, 1920, 1080]])
  calls.length = 0

  state.backend.heads = [primary]
  await sync_outputs(state, commands)
  assert.deepEqual(named(calls, 'output_remove'), [[2]])
})

await test('surface enter/leave tracks head intersections and per-surface max scale', async () => {
  const primary = head({ primary: true })
  const secondary = head({ name: 'DP-1', outputId: 2, x: 1920, width: 1920, height: 1080 })
  const surfaces = new Map([
    [1, { id: 1, x: 100, y: 100, width: 500, height: 300, mapped: true }],
    [2, { id: 2, x: 2000, y: 100, width: 300, height: 200, mapped: true }],
    [3, { id: 3, x: 1700, y: 100, width: 400, height: 300, mapped: true }],
  ])
  const state = state_of({
    heads: [primary, secondary],
    surfaces,
    scale: { milli: 1000, outputs: { 'DP-1': 1800 }, fallback: 1000 },
  })
  const { calls, commands } = recorder()
  await sync_outputs(state, commands)
  assert.deepEqual(named(calls, 'output_enter').sort(), [[1, 0], [2, 2], [3, 0], [3, 2]].sort())
  const scales = Object.fromEntries(named(calls, 'surface_scale').map(([id, value]) => [id, value]))
  assert.deepEqual(scales, { 1: 120, 2: 216, 3: 216 }, 'a spanning surface gets the max scale')
  assert.equal(surface_scale_for(state, surfaces.get(3)), 216)
  calls.length = 0

  surfaces.get(1).x = 2000
  await sync_outputs(state, commands)
  assert.deepEqual(named(calls, 'output_leave'), [[1, 0]])
  assert.deepEqual(named(calls, 'output_enter'), [[1, 2]])
  assert.deepEqual(named(calls, 'surface_scale'), [[1, 216]])
})

await test('scale config parses per-output millis and fallback', () => {
  const parsed = parse_display(JSON.stringify({
    milli: 1000,
    outputs: { 'DP-1': 1500, 'HDMI-A-1': 1.25, '': 2000, bad: 'nope' },
    fallback: 1000,
  }))
  assert.equal(parsed.milli, 1000)
  assert.deepEqual(parsed.outputs, { 'DP-1': 1500, 'HDMI-A-1': 1250 })
  assert.equal(parsed.fallback, 1000)
  assert.equal(milli_for_output(parsed, 'DP-1'), 1500)
  assert.equal(milli_for_output(parsed, ['HDMI-A-1', 'DP-1']), 1250)
  assert.equal(milli_for_output(parsed, 'unknown'), 1000)
  const plain = scale_of(1250)
  assert.equal(plain.outputs, undefined)
  assert.equal(plain.fallback, undefined)
  const with_fallback = scale_of(1000, 0, { outputs: { DP: 1500 }, fallback: 1250 })
  assert.equal(milli_for_output(with_fallback, 'unknown'), 1250)
})

await test('per-output scale config round-trips through write_display', async () => {
  let body = ''
  const scale = scale_of(1000, 0, { outputs: { 'DP-1': 1500 }, fallback: 1250 })
  const saved = await write_display('/tmp/dominux-display.json', scale, {
    write: async (_path, text) => {
      body = text
    },
    make: async () => true,
    move: async () => true,
  })
  assert.equal(saved, true)
  const parsed = parse_display(body)
  assert.equal(parsed.milli, 1000)
  assert.deepEqual(parsed.outputs, { 'DP-1': 1500 })
  assert.equal(parsed.fallback, 1250)
})

await test('logical/physical conversions share the 120ths scale and allow downscale', () => {
  assert.equal(clamp_scale(10), 60, 'downscale clamps at 0.5x, not 1x')
  assert.equal(clamp_scale(5000), 360)
  assert.equal(session_scale({ scale: { milli: 500 } }), 60)
  assert.equal(logical_to_pixels(100, 180), 150)
  assert.equal(pixels_to_logical(150, 180), 100)
  assert.equal(logical_to_pixels(100, 90), 75)
  assert.equal(pixels_to_logical(75, 90), 100)
  assert.equal(configure_size(150, 100, 180).width, 100)
  assert.equal(configure_size(150, 100, 180).height, 67)
  assert.equal(configure_size(75, 75, 90).width, 100, '0.75x logical size is larger than its pixels')
  assert.equal(session_scale({ config: { dpi: 48 } }), 60, 'session downscale reaches 0.5x')
})

await test('surface damage converts through buffer scale before painting', () => {
  const entry = { bufferScale: 2, bufferTransform: 0, damage: [{ x: 10, y: 5, width: 20, height: 10 }] }
  assert.deepEqual(surface_damage_to_buffer(entry, entry.damage, 100, 100), [{ x: 20, y: 10, width: 40, height: 20 }])
})

await test('pointer coordinates are reported in the surface logical scale', () => {
  const calls = []
  const host = {
    now: () => 1000,
    has: () => false,
    call: (name, ...args) => {
      calls.push([name, ...args])
      return 0
    },
  }
  const seat = create_seat(host)
  const entry = { id: 1, x: 0, y: 0, width: 400, height: 300, mapped: true, outputs: new Set([0]) }
  const state = {
    backend: { heads: [head({ primary: true })] },
    scale: { milli: 1500 },
    waylandSurfaces: new Map([[1, entry]]),
  }
  seat.pointer_at(state, 300, 150)
  assert.deepEqual(calls, [
    ['pointer_enter', 1, 1, 200, 100],
    ['pointer_motion', 1, 1000, 200, 100],
  ])
})

await test('viewporter crops the source and scales logical destination to physical pixels', () => {
  const entry = {
    bufferScale: 1,
    bufferTransform: 0,
    viewport: {
      source: { x: 10 * 256, y: 5 * 256, width: 50 * 256, height: 25 * 256 },
      destination: { width: 100, height: 50 },
    },
  }
  assert.deepEqual(source_rect(entry, 200, 100), { x: 10, y: 5, width: 50, height: 25 })
  assert.deepEqual(destination_pixels(entry, 200, 100, 180), {
    logical: { width: 100, height: 50 },
    width: 150,
    height: 75,
  })
  const full = { bufferScale: 2, bufferTransform: 0, viewport: { source: null, destination: null } }
  assert.deepEqual(destination_pixels(full, 400, 200, 240), {
    logical: { width: 200, height: 100 },
    width: 400,
    height: 200,
  })
  const rotated = { bufferScale: 1, bufferTransform: 1, viewport: { source: null, destination: null } }
  assert.deepEqual(destination_pixels(rotated, 200, 100, 120).logical, { width: 100, height: 200 })
})
