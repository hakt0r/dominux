// pointer-motion-mask — PointerMotion always matches; while a button is held
// ButtonMotion and the matching ButtonN Motion masks match as well.

import { assert, test } from 'test:runner'
import { EVENT, EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { create_window, set_event_mask } from 'rt:x11/server/windows.js'
import { button, motion } from '../src/server/input.js'
import { create_client } from '../src/server/connection.js'
import { open_client } from './wire.js'

const SENSORS = [
  ['pointer', EVENT_MASK.PointerMotion],
  ['button', EVENT_MASK.ButtonMotion],
  ['b1', EVENT_MASK.Button1Motion],
  ['b2', EVENT_MASK.Button2Motion],
  ['b3', EVENT_MASK.Button3Motion],
  ['b4', EVENT_MASK.Button4Motion],
  ['b5', EVENT_MASK.Button5Motion],
]

const setup = () => {
  const { state, client } = open_client()
  const root = state.resources.get(state.screen.root)
  const window = create_window(state, client, root, client.base | 0x100, {
    x: 100,
    y: 100,
    width: 400,
    height: 300,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: {},
  })
  window.mapped = true
  state.input.pointer.x = 150
  state.input.pointer.y = 150
  state.hooks.input.sync_pointer_focus(state)
  const sensors = SENSORS.map(([name, mask]) => {
    const observer = create_client(state, 0, name)
    observer.setupDone = true
    set_event_mask(window, observer, mask)
    observer.out.length = 0
    return [name, observer]
  })
  return { state, sensors }
}

const fired = (sensors) => {
  const names = sensors.filter(([, client]) => client.out.some((bytes) => bytes[0] === EVENT.MotionNotify))
    .map(([name]) => name)
  for (const [, client] of sensors) client.out.length = 0
  return names
}

await test('pointer motion without buttons matches only PointerMotion', () => {
  const { state, sensors } = setup()
  motion(state, 160, 150)
  assert.deepEqual(fired(sensors), ['pointer'], 'only PointerMotion sees buttonless motion')
})

await test('held buttons select ButtonMotion and the matching ButtonN Motion bits', () => {
  const { state, sensors } = setup()
  button(state, 1, true)
  fired(sensors)
  motion(state, 160, 150)
  assert.deepEqual(
    fired(sensors),
    ['pointer', 'button', 'b1'],
    'button 1 selects PointerMotion, ButtonMotion and Button1Motion',
  )

  button(state, 2, true)
  fired(sensors)
  motion(state, 170, 150)
  assert.deepEqual(fired(sensors), ['pointer', 'button', 'b1', 'b2'], 'a second held button adds Button2Motion')

  button(state, 5, true)
  fired(sensors)
  motion(state, 180, 150)
  assert.deepEqual(fired(sensors), ['pointer', 'button', 'b1', 'b2', 'b5'], 'button 5 adds Button5Motion')

  button(state, 1, false)
  button(state, 5, false)
  fired(sensors)
  motion(state, 190, 150)
  assert.deepEqual(fired(sensors), ['pointer', 'button', 'b2'], 'releasing buttons removes their individual bits')

  button(state, 2, false)
  fired(sensors)
  motion(state, 200, 150)
  assert.deepEqual(fired(sensors), ['pointer'], 'no held buttons return to PointerMotion')
})
