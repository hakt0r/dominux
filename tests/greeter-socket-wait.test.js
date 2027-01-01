// greeter-socket-wait — waiting for an X socket polls at 25 ms intervals over
// the same four second budget and does not sleep after the last attempt.

import { assert, test } from 'test:runner'
import { wait_for_socket } from '../src/greeter/surface.js'

const missing = () => {
  throw new Error('missing')
}

await test('wait_for_socket detects a late socket within a 25 ms poll interval', async () => {
  const sleeps = []
  let reads = 0
  const stat_of = () => {
    reads += 1
    if (reads < 2) throw new Error('missing')
    return { size: 0 }
  }
  const found = await wait_for_socket('/tmp/.X11-unix/X1', {
    stat_of,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(found, true)
  assert.deepEqual(sleeps, [25], 'the default wait interval is 25 ms')
})

await test('wait_for_socket does not sleep after the final attempt', async () => {
  const sleeps = []
  const found = await wait_for_socket('/nope', {
    attempts: 3,
    delay: 25,
    stat_of: missing,
    sleep: async (ms) => {
      sleeps.push(ms)
    },
  })
  assert.equal(found, false)
  assert.deepEqual(sleeps, [25, 25], 'only the two gaps between three attempts sleep')
})
