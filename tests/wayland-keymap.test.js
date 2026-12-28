// wayland-keymap — XKB repeat, keymap refresh and modifier propagation.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { set_repeat } from '../src/server/input.js'
import { open_wayland } from '../src/wayland/index.js'
import { build_keymap, modifier_state_of, repeat_info_of } from '../src/wayland/keymap.js'
import { de_model } from './fixtures/xkb-de.js'

const commands_of = () => ({
  configure: async () => 0,
  frame_done: async () => 0,
  release_buffer: async () => 0,
  close_surface: async () => 0,
  buffer_copy: async () => 0,
  buffer_fd: async () => -1,
  popup_done: async () => 0,
  decoration: async () => 0,
  surface_scale: async () => 0,
  output: async () => 0,
  presentation_done: async () => 0,
})

const fake_host = (calls, keymaps) => ({
  fd: 9,
  socket: '/run/x/dominux-1-wayland',
  commands: commands_of(),
  has: (name) =>
    ['set_keymap', 'keyboard_repeat_info', 'keyboard_enter', 'keyboard_leave', 'keyboard_modifiers'].includes(name),
  call: async (name, ...args) => {
    calls.push([name, ...args])
    return 0
  },
  set_keymap: async (text) => {
    keymaps.push(text)
    return 0
  },
  dispatch: async () => null,
  stop: async () => {},
  flush_clients: async () => 0,
})

await test('repeat_info and modifiers derive from the XKB keyboard record', () => {
  assert.deepEqual(repeat_info_of({ repeatDelay: 600, repeatInterval: 40 }), { delay: 600, interval: 40, rate: 25 })
  assert.deepEqual(repeat_info_of({ repeatDelay: 500, repeatInterval: 0 }), { delay: 500, interval: 0, rate: 0 })
  assert.deepEqual(repeat_info_of({}), { delay: 0, interval: 0, rate: 0 })
  assert.deepEqual(
    modifier_state_of({
      shift: true,
      control: true,
      mod4: true,
      latchedMods: 0x01,
      lockedMods: 0x02,
      group: 3,
    }),
    { depressed: 0x45, latched: 1, locked: 2, group: 3 },
  )
})

await test('open_wayland sends the XKB keymap, repeat_info and focused modifiers', async () => {
  const state = create_state({ width: 800, height: 600 })
  state.screen.width = 800
  state.screen.height = 600
  state.input.keyboard.repeatDelay = 600
  state.input.keyboard.repeatInterval = 40
  state.input.keyboard.shift = true
  state.input.keyboard.lockedMods = 0x02
  state.input.keyboard.group = 1
  state.keymapModel = de_model()
  const calls = []
  const keymaps = []
  const host = fake_host(calls, keymaps)
  const handle = await open_wayland(
    state,
    { wayland: true, display: 1 },
    { open_host: async () => host },
  )
  assert.ok(handle !== null)
  assert.equal(keymaps.length, 1)
  assert.ok(keymaps[0].includes('symbols[Group1]= [ 0xf6, 0xd6, 0xfe57, 0xfe58 ]'))
  const repeat = calls.filter(([name]) => name === 'keyboard_repeat_info')
  assert.deepEqual(repeat, [['keyboard_repeat_info', 1, 25, 600]])
  handle.seat.focus(7)
  calls.length = 0
  await state.waylandKeymapRefresh()
  assert.equal(keymaps.length, 2)
  assert.ok(keymaps[1].includes('0xf6'))
  const modifiers = calls.filter(([name]) => name === 'keyboard_modifiers')
  assert.deepEqual(modifiers, [['keyboard_modifiers', 1, 0x01, 0, 0x02, 1]])
  const repeats = calls.filter(([name]) => name === 'keyboard_repeat_info')
  assert.deepEqual(repeats, [['keyboard_repeat_info', 1, 25, 600]])
  await handle.stop()
})

await test('a runtime XKB map refresh rebuilds the keymap and set_repeat updates repeat_info', async () => {
  const state = create_state({ width: 800, height: 600 })
  state.screen.width = 800
  state.screen.height = 600
  state.input.keyboard.repeatDelay = 500
  state.input.keyboard.repeatInterval = 50
  const calls = []
  const keymaps = []
  const host = fake_host(calls, keymaps)
  const handle = await open_wayland(
    state,
    { wayland: true, display: 1 },
    { open_host: async () => host },
  )
  assert.ok(handle !== null)
  state.input.keyboard.repeatDelay = 300
  state.input.keyboard.repeatInterval = 25
  set_repeat(state, 300, 25)
  const repeat = calls.filter(([name]) => name === 'keyboard_repeat_info').at(-1)
  assert.deepEqual(repeat, ['keyboard_repeat_info', 1, 40, 300])
  state.keymapModel = de_model()
  await state.waylandKeymapRefresh()
  assert.ok(keymaps.at(-1).includes('symbols[Group2]= [ 0x3b, 0x3a ]'))
  assert.equal(build_keymap(state).includes('symbols[Group2]'), true)
  await handle.stop()
})
