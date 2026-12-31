// bt backend foundation — idempotent discovery, surfaced filter errors,
// optimistic discovery state, desired-state guards and pairer initial phase.

import { assert, test } from 'test:runner'
import { create_backend } from '../src/tray/bt/backend.js'
import { create_pairer } from '../src/tray/bt/pairing.js'
import { ADAPTER_IFACE } from '../src/tray/bt/bluez.js'
import { create_bus, HEADSET, KEYBOARD, named, settle } from './tray-bt-helpers.js'

const deferred = () => {
  let resolve = null
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test('StartDiscovery AlreadyExists and StopDiscovery InProgress are idempotent successes', async () => {
  const failures = [
    { key: `${ADAPTER_IFACE}.StartDiscovery`, error: named('org.bluez.Error.AlreadyExists') },
    { key: `${ADAPTER_IFACE}.StopDiscovery`, error: named('org.bluez.Error.InProgress') },
  ]
  const bus = create_bus({ failures })
  const backend = create_backend({ bus, now: () => 1000 })
  assert.equal(await backend.start(), true)
  const started = await backend.start_discovery()
  assert.ok(!(started instanceof Error))
  assert.equal(backend.adapter().discovering, true)
  const stopped = await backend.stop_discovery()
  assert.ok(!(stopped instanceof Error))
  assert.equal(backend.adapter().discovering, false)
  assert.equal(bus.calls.filter((request) => request.member === 'StopDiscovery').length, 1)
})

test('SetDiscoveryFilter errors are surfaced and revert the optimistic state', async () => {
  const bus = create_bus()
  const original = bus.call
  const entered = deferred()
  let release = null
  bus.call = async (request) => {
    if (request.member === 'SetDiscoveryFilter') {
      entered.resolve(true)
      return new Promise((resolve) => {
        release = resolve
      })
    }
    return original(request)
  }
  const backend = create_backend({ bus, now: () => 1000 })
  assert.equal(await backend.start(), true)
  const pending = backend.start_discovery()
  await entered.promise
  assert.equal(backend.adapter().discovering, true, 'discovery is patched optimistically before D-Bus')
  release(named('org.bluez.Error.NotSupported', 'filter rejected'))
  const result = await pending
  assert.ok(result instanceof Error)
  assert.equal(result.name, 'org.bluez.Error.NotSupported')
  assert.equal(backend.adapter().discovering, false, 'the optimistic state is reverted on failure')
  assert.equal(bus.calls.some((request) => request.member === 'StartDiscovery'), false)
})

test('an optimistic discovery stop deadline stops discovery without a signal', async () => {
  let clock = 1000
  const bus = create_bus()
  const backend = create_backend({ bus, now: () => clock })
  assert.equal(await backend.start(), true)
  await backend.start_discovery()
  clock += 30001
  backend.tick(clock)
  await settle()
  await settle()
  assert.equal(bus.calls.filter((request) => request.member === 'StopDiscovery').length, 1)
  assert.equal(backend.adapter().discovering, false)
})

test('already-desired device state is a no-op guard', async () => {
  const bus = create_bus()
  let changes = 0
  const backend = create_backend({ bus, now: () => 1000, on_change: () => { changes += 1 } })
  assert.equal(await backend.start(), true)
  bus.calls.length = 0
  assert.ok(!((await backend.connect(HEADSET)) instanceof Error))
  assert.ok(!((await backend.pair(HEADSET)) instanceof Error))
  assert.ok(!((await backend.disconnect(KEYBOARD)) instanceof Error))
  assert.ok(!((await backend.set_trusted(HEADSET, true)) instanceof Error))
  assert.equal(bus.calls.filter((request) => request.member === 'Connect').length, 0)
  assert.equal(bus.calls.filter((request) => request.member === 'Pair').length, 0)
  assert.equal(bus.calls.filter((request) => request.member === 'Disconnect').length, 0)
  assert.equal(bus.calls.filter((request) => request.member === 'Set').length, 0)
  await backend.connect(KEYBOARD)
  assert.equal(changes, 1, 'a successful connect patch announces the change')
})

test('the pairer starts already-paired devices in connecting, not pairing', async () => {
  const bus = create_bus()
  const backend = create_backend({ bus, now: () => 1000 })
  assert.equal(await backend.start(), true)
  let changes = 0
  const pairer = create_pairer({
    backend,
    now: () => 1000,
    on_change: () => {
      changes += 1
    },
  })
  const job = pairer.start(KEYBOARD)
  assert.equal(job.state, 'connecting')
  assert.ok(changes >= 1, 'starting the job marks state dirty')
  await settle()
  await settle()
  assert.equal(job.state, 'connected')
  assert.equal(bus.calls.filter((request) => request.member === 'Pair').length, 0)
})
