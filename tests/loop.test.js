// loop — the per-tick guard swallows and rate-limits backend failures.

import { test, assert } from 'test:runner'
import { guard_tick, tick_error_reporter } from '../src/server/loop.js'

const collect = () => {
  const messages = []
  const log = { error: (scope, message, extra) => messages.push(extra.message) }
  return { messages, log }
}

await test('a failing tick call is logged once and does not throw', async () => {
  const { messages, log } = collect()
  const report = tick_error_reporter(log)
  await guard_tick(report, () => { throw new Error('boom') })
  await guard_tick(report, () => { throw new Error('boom') })
  await guard_tick(report, () => { throw new Error('other') })
  assert.deepEqual(messages, ['boom', 'other'], 'each distinct failure is logged once')
})

await test('a resolving tick call passes through without logging', async () => {
  const { messages, log } = collect()
  const report = tick_error_reporter(log)
  assert.equal(await guard_tick(report, () => 42), 42, 'the result flows through')
  assert.deepEqual(messages, [], 'no error is logged')
})
