import { assert, test } from 'test:runner'
import { create_provider, item, menu, section } from '../src/tray/provider.js'

const deferred = () => {
  let resolve = null
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const flush = async (rounds = 12) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

const provider_of = (options = {}) =>
  create_provider({
    id: 'net',
    title: 'Network',
    element: () => ({ text: 'net', tone: 'good' }),
    menu: () => menu({ title: 'Network', sections: [section('', [item({ label: 'A' })])] }),
    ...options,
  })

test('provider refresh honours its interval and force bypasses it', async () => {
  const calls = []
  const provider = provider_of({
    interval: 1000,
    update: async ({ now }) => calls.push(now),
  })
  assert.equal(await provider.refresh(1000), true)
  assert.equal(await provider.refresh(1500), false)
  assert.equal(await provider.refresh(2000), true)
  assert.equal(await provider.refresh(2001, true), true)
  assert.deepEqual(calls, [1000, 2000, 2001])
})

test('a refresh tick while one is in flight is queued once and never overlapped', async () => {
  const gates = []
  let active = 0
  let peak = 0
  const provider = provider_of({
    interval: 1000,
    update: async ({ now }) => {
      const gate = deferred()
      gates.push({ now, gate })
      active += 1
      peak = Math.max(peak, active)
      await gate.promise
      active -= 1
    },
  })
  const first = provider.refresh(1000)
  assert.equal(gates.length, 1, 'the update begins synchronously')
  const second = provider.refresh(2000)
  const third = provider.refresh(2500)
  assert.equal(gates.length, 1, 'no concurrent update starts')
  gates[0].gate.resolve(true)
  await flush()
  assert.equal(gates.length, 2, 'the due tick runs once after the in-flight update')
  assert.equal(gates[1].now, 2500, 'queued ticks coalesce to the latest time')
  assert.equal(peak, 1, 'updates never overlap')
  gates[1].gate.resolve(true)
  assert.deepEqual(await Promise.all([first, second, third]), [true, true, true])
  assert.equal(active, 0)
})

test('a failing update rejects refresh and the failed attempt still honours the interval', async () => {
  const provider = provider_of({
    interval: 1000,
    update: async () => {
      throw new Error('backend down')
    },
  })
  const error = await provider.refresh(1000).catch((failure) => failure)
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'backend down')
  assert.equal(await provider.refresh(1500), false)
})

test('pending is only emitted on normalized items when explicitly true', () => {
  const plain = item({ label: 'Plain', action: 'a' })
  assert.equal('pending' in plain, false)
  const off = item({ label: 'Off', action: 'a', pending: false })
  assert.equal('pending' in off, false)
  const busy = item({ label: 'Busy', action: 'a', pending: true })
  assert.equal(busy.pending, true)
  assert.equal(item({ label: 'Again', action: 'a' }).pending, undefined)
})
