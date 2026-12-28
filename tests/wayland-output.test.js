// wayland-output — initial output sync at open and live output/scale updates.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { apply_wayland_scale, open_wayland } from '../src/wayland/index.js'
import { output_scale, output_update, session_scale } from '../src/wayland/surface.js'

const commands_of = (outputs, { rejects = false } = {}) => ({
  configure: async () => 0,
  frame_done: async () => 0,
  release_buffer: async () => 0,
  close_surface: async () => 0,
  buffer_copy: async () => 0,
  buffer_fd: async () => -1,
  popup_done: async () => 0,
  decoration: async () => 0,
  surface_scale: async () => 0,
  output: (...args) => {
    outputs.push(args)
    return rejects ? Promise.reject(new Error('output failed')) : Promise.resolve(0)
  },
  presentation_done: async () => 0,
})

const host_of = (calls, options = {}) => {
  const commands = commands_of(calls.outputs, options)
  const host = {
    fd: 9,
    socket: '/run/x/dominux-1-wayland',
    commands,
    has: () => false,
    call: async () => 0,
    dispatch: async () => null,
    stop: async () => {},
    flush_clients: async () => 0,
    set_keymap: async () => 0,
  }
  return host
}

const open_with_fake = async ({ milli = 1000, screen = { width: 1920, height: 1080 } } = {}) => {
  const state = create_state({ width: screen.width, height: screen.height })
  state.screen.width = screen.width
  state.screen.height = screen.height
  state.scale = { milli }
  const calls = { outputs: [], names: [] }
  const host = host_of(calls)
  const handle = await open_wayland(
    state,
    { wayland: true, display: 1 },
    {
      open_host: async (name, on_event, options) => {
        calls.names.push([name, options.library])
        calls.on_event = on_event
        return host
      },
    },
  )
  return { state, calls, host, handle }
}

await test('open_wayland syncs the current screen and scale into wl_output immediately', async () => {
  const { state, calls, handle } = await open_with_fake({ milli: 1500, screen: { width: 2560, height: 1440 } })
  assert.ok(handle !== null, 'the wayland handle opened')
  assert.deepEqual(calls.names, [['dominux-1-wayland', undefined]])
  assert.deepEqual(calls.outputs, [[2560, 1440, 2, 'dominux', 'dominux', 'dominux display']])
  assert.equal(state.waylandCommands.output !== undefined, true)
  assert.equal(state.waylandSeat !== undefined, true)
  await handle.stop()
})

await test('open_wayland defaults the output to the fallback when the screen is not ready', async () => {
  const { calls, handle } = await open_with_fake({ milli: 1000, screen: { width: 0, height: 0 } })
  assert.deepEqual(calls.outputs, [[640, 480, 1, 'dominux', 'dominux', 'dominux display']])
  await handle.stop()
})

await test('a rejected initial output update does not prevent opening', async () => {
  const state = create_state({ width: 800, height: 600 })
  state.screen.width = 800
  state.screen.height = 600
  const calls = { outputs: [], names: [] }
  const host = host_of(calls, { rejects: true })
  const handle = await open_wayland(
    state,
    { wayland: true, display: 2 },
    { open_host: async () => host },
  )
  assert.ok(handle !== null)
  assert.equal(calls.outputs.length, 1)
  await handle.stop()
})

await test('a host that fails to open degrades to null', async () => {
  const state = create_state({ width: 800, height: 600 })
  const handle = await open_wayland(
    state,
    { wayland: true, display: 1 },
    { open_host: async () => null },
  )
  assert.equal(handle, null)
})

await test('a host without commands is closed and degrades to null', async () => {
  const state = create_state({ width: 800, height: 600 })
  let stopped = false
  const host = {
    fd: 1,
    call: async () => 0,
    stop: async () => {
      stopped = true
    },
  }
  const handle = await open_wayland(
    state,
    { wayland: true, display: 1 },
    { open_host: async () => host },
  )
  assert.equal(handle, null)
  assert.equal(stopped, true)
})

await test('live scale updates still reach both surfaces and the output', async () => {
  const calls = []
  const outputs = []
  const commands = {
    surface_scale: async (id, scale) => {
      calls.push([id, scale])
      return 0
    },
    output: async (...args) => {
      outputs.push(args)
      return 0
    },
  }
  const state = {
    scale: { milli: 2000 },
    screen: { width: 1024, height: 768 },
    waylandSurfaces: new Map([[5, { id: 5 }]]),
    waylandCommands: commands,
  }
  assert.equal(await apply_wayland_scale(state), 1)
  assert.deepEqual(calls, [[5, 240]])
  assert.deepEqual(outputs, [[1024, 768, 2, 'dominux', 'dominux', 'dominux display']])
})

await test('output_scale and output_update follow the current state', async () => {
  assert.equal(output_scale({ scale: { milli: 1500 } }), 2)
  assert.equal(output_scale({ scale: { milli: 1000 } }), 1)
  assert.equal(output_scale({ scale: { milli: 3000 } }), 3)
  assert.equal(session_scale({ scale: { milli: 1500 } }), 180)
  const outputs = []
  await output_update({ screen: { width: 800, height: 600 }, scale: { milli: 1500 } }, commands_of(outputs))
  assert.deepEqual(outputs, [[800, 600, 2, 'dominux', 'dominux', 'dominux display']])
  await output_update({ screen: { width: 800, height: 600 } }, {})
  assert.equal(outputs.length, 1, 'a host without output is a no-op')
})
