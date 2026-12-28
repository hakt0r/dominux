// wayland-scale — a live UI scale reaches every Wayland surface.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import { apply_wayland_scale } from '../src/wayland/index.js'
import { create_surface_mapper, session_scale } from '../src/wayland/surface.js'

const surfaces_of = (...ids) => new Map(ids.map((id) => [id, { id }]))

const recorder = ({ fail = [], output = true, outputFails = false } = {}) => {
  const calls = []
  const outputs = []
  const surface_scale = (id, scale) => {
    calls.push([id, scale])
    return fail.includes(id) ? Promise.reject(new Error(`surface ${id}`)) : Promise.resolve(0)
  }
  const send_output = (width, height, scale, name, make, model) => {
    outputs.push([width, height, scale, name, make, model])
    return outputFails ? Promise.reject(new Error('output')) : Promise.resolve(0)
  }
  const decoration = () => Promise.resolve(0)
  const configure = () => Promise.resolve(0)
  const commands = { surface_scale, decoration, configure }
  if (output) commands.output = send_output
  return { calls, outputs, commands }
}

await test('apply_wayland_scale sends 1.0 as 120 to every surface once', async () => {
  const { calls, commands } = recorder()
  const state = { scale: { milli: 1000 }, waylandSurfaces: surfaces_of(4, 9), waylandCommands: commands }
  const count = await apply_wayland_scale(state)
  assert.equal(count, 2)
  assert.deepEqual(calls, [[4, 120], [9, 120]])
})

await test('fractional scales map milli to 120ths', async () => {
  const cases = [[1000, 120], [1500, 180], [2000, 240], [1250, 150]]
  for (const [milli, sixths] of cases) {
    const { calls, commands } = recorder()
    const state = { scale: { milli }, waylandSurfaces: surfaces_of(7), waylandCommands: commands }
    assert.equal(await apply_wayland_scale(state), 1)
    assert.deepEqual(calls, [[7, sixths]])
  }
})

await test('one failing surface does not stop the others', async () => {
  const { calls, commands } = recorder({ fail: [5] })
  const state = { scale: { milli: 1500 }, waylandSurfaces: surfaces_of(5, 6, 7), waylandCommands: commands }
  const count = await apply_wayland_scale(state)
  assert.equal(count, 2, 'only the two healthy surfaces count')
  assert.deepEqual(calls, [[5, 180], [6, 180], [7, 180]], 'the failure did not short-circuit the rest')
})

await test('Wayland off updates nothing and does not throw', async () => {
  assert.equal(await apply_wayland_scale({}), 0)
  assert.equal(await apply_wayland_scale({ scale: { milli: 1500 } }), 0)
  const { commands } = recorder()
  assert.equal(await apply_wayland_scale({ waylandSurfaces: null, waylandCommands: commands }), 0)
  assert.equal(await apply_wayland_scale({ waylandSurfaces: surfaces_of(1) }), 0)
})

await test('session_scale prefers the live scale over config.dpi', () => {
  const state = { scale: { milli: 1500 }, config: { dpi: 192 }, screen: { width: 1920, mmWidth: 254 } }
  assert.equal(session_scale(state), 180)
})

await test('session_scale falls back to config.dpi', () => {
  assert.equal(session_scale({ config: { dpi: 144 } }), 180)
  assert.equal(session_scale({ config: { dpi: 192 } }), 240)
})

await test('session_scale derives the scale from the screen when nothing is configured', () => {
  assert.equal(session_scale({ screen: { width: 1920, mmWidth: 254 } }), 240)
  assert.equal(session_scale({}), 120, '96 dpi is the default')
})

await test('session_scale clamps to 60..360 so downscale works', () => {
  assert.equal(session_scale({ scale: { milli: 500 } }), 60)
  assert.equal(session_scale({ scale: { milli: 5000 } }), 360)
  assert.equal(session_scale({ config: { dpi: 48 } }), 60)
  assert.equal(session_scale({ config: { dpi: 400 } }), 360)
})

await test('a surface decorated after a scale change gets the live scale', async () => {
  const state = create_state({ width: 800, height: 600 })
  const { calls, commands } = recorder()
  const mapper = create_surface_mapper(state, commands)
  await mapper.handle({ type: EVENT_TYPES.SURFACE_NEW, a: 3 })
  await mapper.handle({ type: EVENT_TYPES.TOPLEVEL, a: 3, text: '' })
  state.scale = { milli: 2000 }
  await mapper.sync(state)
  assert.deepEqual(calls, [[3, 240]], 'decorate reads state.scale when the surface appears')
})

await test('one wl_output update carries the integer scale and physical size', async () => {
  const cases = [[1000, 1], [1500, 2], [2000, 2], [3000, 3]]
  for (const [milli, integer] of cases) {
    const { outputs, commands } = recorder()
    const screen = { width: 1920, height: 1080 }
    const state = { scale: { milli }, screen, waylandSurfaces: surfaces_of(2), waylandCommands: commands }
    await apply_wayland_scale(state)
    assert.equal(outputs.length, 1, 'exactly one output update per change')
    assert.deepEqual(outputs[0], [1920, 1080, integer, 'dominux', 'dominux', 'dominux display'])
  }
})

await test('the output update is sent even when no surface is live', async () => {
  const { outputs, commands } = recorder()
  const screen = { width: 800, height: 600 }
  const state = { scale: { milli: 1500 }, screen, waylandSurfaces: surfaces_of(), waylandCommands: commands }
  assert.equal(await apply_wayland_scale(state), 0)
  assert.deepEqual(outputs, [[800, 600, 2, 'dominux', 'dominux', 'dominux display']])
})

await test('a host without dxwl_output is a silent no-op', async () => {
  const { outputs, commands } = recorder({ output: false })
  const screen = { width: 1920, height: 1080 }
  const state = { scale: { milli: 2000 }, screen, waylandSurfaces: surfaces_of(8), waylandCommands: commands }
  assert.equal(await apply_wayland_scale(state), 1, 'surface scaling still works')
  assert.equal(outputs.length, 0)
})

await test('Wayland off sends no output update', async () => {
  const { outputs, commands } = recorder()
  await apply_wayland_scale({})
  const screen = { width: 1920, height: 1080 }
  await apply_wayland_scale({ scale: { milli: 2000 }, screen, waylandCommands: commands })
  assert.equal(outputs.length, 0)
})

await test('a throwing output host is swallowed', async () => {
  const { outputs, commands } = recorder({ outputFails: true })
  const screen = { width: 1024, height: 768 }
  const state = { scale: { milli: 1500 }, screen, waylandSurfaces: surfaces_of(1), waylandCommands: commands }
  assert.equal(await apply_wayland_scale(state), 1)
  assert.equal(outputs.length, 1, 'it was attempted once')
})

await test('per-output scale config drives per-head outputs and surface preferred scale', async () => {
  const calls = []
  const record = (name) => async (...args) => {
    calls.push([name, ...args])
    return 0
  }
  const commands = {
    output_meta: record('output_meta'),
    output_add: record('output_add'),
    output_logical: record('output_logical'),
    output_remove: record('output_remove'),
    output_enter: record('output_enter'),
    output_leave: record('output_leave'),
    surface_scale: record('surface_scale'),
  }
  const heads = [
    {
      name: 'eDP-1',
      outputId: 1,
      primary: true,
      active: true,
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      mmWidth: 300,
      mmHeight: 190,
      mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 60 },
    },
    {
      name: 'DP-1',
      outputId: 2,
      active: true,
      x: 1920,
      y: 0,
      width: 1920,
      height: 1080,
      mmWidth: 300,
      mmHeight: 190,
      mode: { hdisplay: 1920, vdisplay: 1080, vrefresh: 60 },
    },
  ]
  const surface = { id: 1, x: 2000, y: 10, width: 500, height: 300, mapped: true }
  const state = {
    backend: { heads },
    scale: { milli: 1000, outputs: { 'DP-1': 1500 }, fallback: 1000 },
    waylandSurfaces: new Map([[1, surface]]),
    waylandCommands: commands,
  }
  assert.equal(await apply_wayland_scale(state), 1)
  assert.deepEqual(calls.filter(([name]) => name === 'surface_scale'), [['surface_scale', 1, 180]])
  assert.deepEqual(calls.filter(([name]) => name === 'output_enter'), [['output_enter', 1, 2]])
  const adds = calls.filter(([name]) => name === 'output_add').map(([, ...args]) => args)
  assert.deepEqual(adds.map((args) => [args[0], args[6]]), [[0, 1], [2, 2]])
})
