import { assert, test } from 'test:runner'
import { connect } from '../src/dbus/bus.js'
import { fake_bus, signal, sleep } from './dbus-bus-helpers.js'

const connect_with = async (link, options = {}) => {
  const bus = await connect({ transport: link, ...options })
  assert.ok(!(bus instanceof Error), bus?.message)
  return bus
}

await test('pump waits through the link wait_readable hook instead of a 1ms sleep loop', async () => {
  const { link } = fake_bus()
  const waits = []
  const sleeps = []
  link.wait_readable = async (timeout) => {
    waits.push(timeout)
    await sleep(Math.min(timeout, 5))
    return false
  }
  const bus = await connect_with(link, {
    sleep: (ms) => {
      sleeps.push(ms)
      return sleep(ms)
    },
  })
  const started = Date.now()
  await bus.pump({ timeout: 22 })
  assert.ok(Date.now() - started >= 15, 'pump waited for its deadline')
  assert.ok(waits.length >= 1, 'wait_readable was used')
  assert.ok(waits.length <= 8, `bounded wait slices, got ${waits.length}`)
  assert.ok(waits.every((ms) => ms >= 1 && ms <= 22), `waits are bounded: ${waits.join(',')}`)
  assert.deepEqual(sleeps, [], 'no sleep polling between idle poll steps')
  await bus.close()
})

await test('idle pump waits on the link hook with no sleep fallback', async () => {
  const { link } = fake_bus()
  const sleeps = []
  const bus = await connect_with(link, {
    sleep: (ms) => {
      sleeps.push(ms)
      return sleep(ms)
    },
  })
  await bus.pump({ timeout: 24 })
  assert.deepEqual(sleeps, [], 'no sleep fallback in the pump loop')
  await bus.close()
})

await test('pump wakes immediately when wait_readable reports a readable link', async () => {
  const { link } = fake_bus()
  const waits = []
  let pushed = false
  link.wait_readable = async (timeout) => {
    waits.push(timeout)
    if (!pushed) {
      pushed = true
      link.push(signal({ body: [] }))
      return true
    }
    await sleep(Math.min(timeout, 5))
    return false
  }
  const bus = await connect_with(link)
  const hits = []
  bus.on({ interface: 'a.b', member: 'Changed' }, (info) => hits.push(info))
  const started = Date.now()
  const count = await bus.pump({ timeout: 500, until: () => hits.length >= 1 })
  assert.equal(count, 1)
  assert.equal(hits.length, 1)
  assert.ok(Date.now() - started < 100, 'a readable link woke pump early')
  assert.ok(waits.length >= 1)
  await bus.close()
})
