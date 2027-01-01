import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { run_ticks, wait_event } from '../src/subsystems/worker.js'
import { run_portal } from '../src/subsystems/portal/index.js'
import { fake_bus as fake_portal_bus } from './portal-helpers.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const manual_bus = () => {
  const waiters = new Set()
  const bus = {
    calls: 0,
    wait_event({ signal } = {}) {
      bus.calls += 1
      if (signal?.aborted === true) return Promise.resolve('aborted')
      return new Promise((resolve) => {
        const finish = (reason) => {
          waiters.delete(finish)
          signal?.removeEventListener?.('abort', on_abort)
          resolve(reason)
        }
        const on_abort = () => finish('aborted')
        signal?.addEventListener?.('abort', on_abort, { once: true })
        waiters.add(finish)
      })
    },
    wake() {
      for (const finish of [...waiters]) finish('event')
    },
  }
  return bus
}

await test('subsystem ticks wake on bus events instead of a fixed 8 ms sleep', async () => {
  const bus = manual_bus()
  const controller = new AbortController()
  let ticks = 0
  const running = run_ticks({
    signal: controller.signal,
    bus,
    tick: () => {
      ticks += 1
    },
  })
  await sleep(1)
  assert.equal(ticks, 1)
  assert.equal(bus.calls, 1, 'the loop is parked in wait_event')
  await sleep(30)
  assert.equal(ticks, 1, 'no periodic 8 ms tick fired while idle')
  bus.wake()
  await sleep(1)
  assert.equal(ticks, 2, 'a bus event woke one tick')
  bus.wake()
  await sleep(1)
  assert.equal(ticks, 3)
  controller.abort()
  await running
  assert.equal(ticks, 3, 'abort stopped the loop without another tick')
})

await test('wait_event returns on timeout and abort signals', async () => {
  const controller = new AbortController()
  assert.equal(await wait_event(null, null, 1), undefined)
  assert.equal(await wait_event(controller.signal, { wait_event: null }, 5), undefined)
  const aborted = new AbortController()
  aborted.abort()
  assert.equal(await wait_event(aborted.signal, null, null), 'aborted')
})

await test('run_portal parks on the abort signal and stops promptly', async () => {
  const bus = fake_portal_bus()
  const controller = new AbortController()
  let ready = 0
  const running = run_portal(
    { signal: controller.signal, log: () => {}, ready: () => { ready += 1 } },
    { bus },
  )
  const deadline = Date.now() + 200
  while (Date.now() < deadline && ready === 0) await sleep(1)
  assert.equal(ready, 1)
  const started = Date.now()
  controller.abort()
  assert.equal(await running, 0)
  assert.ok(Date.now() - started < 100, 'abort woke the loop without waiting for a tick timer')
})

await test('subsystem workers carry no fixed 8 ms sleep loop', async () => {
  const files = [
    '../src/subsystems/worker.js',
    '../src/subsystems/portal/index.js',
    '../src/subsystems/sni/index.js',
    '../src/subsystems/notify/index.js',
    '../src/subsystems/bluetooth/index.js',
  ]
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })
    assert.ok(!text.includes('WAIT_MS = 8'), `${file} still has the fixed 8 ms tick`)
    assert.ok(!text.includes('sleep(WAIT_MS)'), `${file} still sleeps 8 ms between ticks`)
  }
})
