// present-wakeup — fence waits and held present sources must bound the poll
// timeout, or a client fence that signals without a socket write waits for the
// idle tick (up to the 250 ms fence fallback).

import { test, assert } from 'test:runner'
import { present_wakeup } from '../src/server/present.js'
import { kms_timeout } from '../src/backend/display.js'

const now = 100000

await test('an idle present table asks for no deadline', () => {
  const state = { backend: {} }
  assert.equal(present_wakeup(state, now), Infinity)
})

await test('a pending fence wait bounds the poll to a short interval', () => {
  const state = { backend: {}, presentFences: [{ record: {}, until: now + 250 }] }
  const wait = present_wakeup(state, now)
  assert.ok(wait > 0 && wait <= 10, `fence waits poll at ms scale, got ${wait}`)
})

await test('held and retired sources wake at their own deadlines', () => {
  const held = { backend: {}, presentHeld: [{ until: now + 30 }] }
  assert.equal(present_wakeup(held, now), 30)
  const retired = { backend: {}, presentRetired: [{ until: now + 40 }] }
  assert.equal(present_wakeup(retired, now), 40)
})

await test('awaiting and composed presents wake at their expiry', () => {
  const awaiting = { backend: {}, presentAwaiting: [{ since: now - 240 }] }
  assert.equal(present_wakeup(awaiting, now), 10)
  const composed = {
    backend: {},
    presentComposed: new Map([[1, [{ since: now - 990 }]]]),
  }
  assert.equal(present_wakeup(composed, now), 10)
})

await test('kms_timeout carries the fence poll wakeup', () => {
  const state = {
    backend: {
      kms: { mode: { vrefresh: 60 } },
      residualDamage: [],
      primeAwait: null,
      directPending: false,
      flipPending: false,
      sceneDirty: false,
      outputOff: false,
      modeSet: true,
      nextFrameAt: 0,
    },
    presents: [],
    presentFences: [{ record: {}, until: now + 250 }],
  }
  const wait = kms_timeout(state, now)
  assert.ok(wait > 0 && wait <= 10, `kms_timeout wakes for the fence, got ${wait}`)
})
