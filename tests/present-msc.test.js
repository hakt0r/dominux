// present-wakeup — fence waits and held present sources must bound the poll
// timeout, or a client fence that signals without a socket write waits for the
// idle tick (up to the 250 ms fence fallback).

import { assert, test } from 'test:runner'
import { notify_msc, present_wakeup, select_input } from '../src/server/present.js'
import { kms_timeout } from '../src/backend/display.js'
import { create_state } from '../src/server/state.js'
import { create_client, take_output } from '../src/server/connection.js'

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

await test('a scheduled NotifyMSC fires on its target vblank, not a lead early', async () => {
  const WINDOW = 0x400001
  const NOW_MS = 1000000
  const PERIOD = 8333
  const state = create_state({ width: 8, height: 8 })
  state.backend = { headless: true, kms: { mode: { vrefresh: 120 } } }
  state.resources.set(WINDOW, { type: 'window', id: WINDOW })
  const client = create_client(state, 0, 'test')
  state.clients = [client]
  await select_input(state, client, client.base | 0x100, WINDOW, 2)
  state.presentClock = { origin: 100, ust: NOW_MS * 1000, period: PERIOD, real: true }
  const targetMsc = 104
  const targetUs = NOW_MS * 1000 + (targetMsc - 100) * PERIOD
  const real_now = Date.now
  let now = NOW_MS + 33
  Date.now = () => now
  try {
    notify_msc(state, WINDOW, { serial: 7, targetMsc, divisor: 0, remainder: 0 })
    assert.ok(now * 1000 < targetUs, 'the test clock is before the target')
    await state.flushReadbacks(state)
    assert.equal(take_output(client), null, 'nothing is reported before the target vblank')
    now = NOW_MS + 34
    await state.flushReadbacks(state)
    const output = take_output(client)
    assert.ok(output !== null, 'the notification fires at the target vblank')
    const data = new DataView(output.bytes.buffer, output.bytes.byteOffset, output.bytes.byteLength)
    const ust = data.getUint32(24, true) + data.getUint32(28, true) * 0x100000000
    const msc = data.getUint32(32, true) + data.getUint32(36, true) * 0x100000000
    assert.equal(msc, targetMsc, 'the reported MSC is the target')
    assert.equal(ust, targetUs, 'the reported UST is the target vblank')
  } finally {
    Date.now = real_now
  }
})

await test('a flip in flight waits for its event instead of spinning past the frame deadline', () => {
  const state = {
    backend: {
      kms: { mode: { vrefresh: 120 } },
      residualDamage: [],
      primeAwait: null,
      directPending: false,
      flipPending: true,
      flipIssuedAt: 1000,
      nextFrameAt: 1010,
      sceneDirty: false,
      outputOff: false,
      modeSet: true,
    },
    presents: [],
  }
  const wait = kms_timeout(state, 1020)
  assert.ok(wait > 10 && wait < 14, `waits until the stale deadline, got ${wait}`)
  assert.equal(kms_timeout(state, 1040), 0, 'past the stale deadline the display wakes to recover')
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
