// allow-events — a Sync passive grab freezes the pointer until its owner
// replays the press. i3 grabs ButtonPress on every managed client, then asks
// for ReplayPointer so the click still reaches the client under the pointer.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ALLOW, EVENT_MASK, GRAB_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { create_client } from '../src/server/connection.js'
import { ANY_MODIFIER, grab_button } from 'rt:x11/server/grabs.js'
import { allow_events, button } from '../src/server/input.js'
import { open_client } from './wire.js'

const BUTTON = 3
const TARGET_ID = 0x300001

const add_target = (state, owner) => {
  const record = {
    type: 'window',
    id: TARGET_ID,
    owner: owner.id,
    parent: ROOT_WINDOW,
    children: [],
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: {
      eventMasks: new Map([[owner.id, EVENT_MASK.ButtonPress | EVENT_MASK.ButtonRelease]]),
      cursor: 0,
      dontPropagate: 0,
    },
  }
  state.resources.set(record.id, record)
  state.resources.get(ROOT_WINDOW).children.push(record.id)
  return record
}

const grab_press = (state, client) =>
  grab_button(state, {
    client,
    window: TARGET_ID,
    code: BUTTON,
    modifiers: ANY_MODIFIER,
    eventMask: EVENT_MASK.ButtonPress,
    pointerMode: GRAB_MODE.Sync,
    keyboardMode: GRAB_MODE.Async,
    confineTo: 0,
    cursor: 0,
    ownerEvents: 0,
  })

const events_of = (client) => client.out.filter((packet) => packet.length === 32).map((packet) => packet[0])

await test('ReplayPointer forwards a frozen press and release to the client under the pointer', () => {
  const { state, client } = open_client()
  const target = create_client(state, 0, 'target')
  target.setupDone = true
  add_target(state, target)
  grab_press(state, client)
  state.input.pointer.x = 150
  state.input.pointer.y = 150
  button(state, BUTTON, true)
  assert.deepEqual(events_of(client), [4], 'the grab owner receives the press')
  assert.deepEqual(events_of(target), [], 'the target does not receive it while frozen')
  button(state, BUTTON, false)
  assert.deepEqual(events_of(target), [], 'the release is frozen too')
  allow_events(state, client, ALLOW.ReplayPointer)
  assert.deepEqual(events_of(target), [4, 5], 'the target receives the replayed press and release')
  assert.deepEqual(events_of(client), [4], 'the grab owner does not receive the release')
})

await test('ReplayPointer from a client without the grab changes nothing', () => {
  const { state, client } = open_client()
  const target = create_client(state, 0, 'target')
  target.setupDone = true
  add_target(state, target)
  grab_press(state, client)
  state.input.pointer.x = 150
  state.input.pointer.y = 150
  button(state, BUTTON, true)
  allow_events(state, target, ALLOW.ReplayPointer)
  assert.deepEqual(events_of(target), [], 'a stranger cannot replay the press')
  assert.deepEqual(events_of(client), [4], 'the owner keeps the grab')
})
