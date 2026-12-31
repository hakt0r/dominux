// bt refresh latency — refresh/menu must not wait for agent registration,
// reconnect/pump work, or a queued periodic load.

import { assert, test } from 'test:runner'
import { create_bt } from '../src/tray/bt/index.js'
import {
  ADAPTER_IFACE,
  AGENT_MANAGER_IFACE,
  AGENT_PATH,
  OBJECT_MANAGER,
  UI_TIMEOUT_MS,
} from '../src/tray/bt/bluez.js'
import {
  by_more,
  create_bus,
  flat,
  HEADSET,
  MOUSE,
  MOUSE_PATH,
  managed,
  named,
  setup,
} from './tray-bt-helpers.js'

const deferred = () => {
  const { promise, resolve } = Promise.withResolvers()
  return { promise, resolve }
}
const flush = async (rounds = 64) => {
  for (let turn = 0; turn < rounds; turn += 1) await Promise.resolve()
}
const race = (promise, ms) =>
  Promise.race([
    Promise.resolve(promise).then((value) => ({ value })),
    new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), ms)),
  ])
const error_row = (model) => flat(model).find((entry) => entry.label === 'Action failed') ?? null

await test('refresh lists devices promptly without waiting for agent registration', async () => {
  const bus = create_bus()
  const original = bus.call
  bus.call = async (request) => {
    if (request.member === 'GetManagedObjects') {
      await new Promise((resolve) => setTimeout(resolve, 15))
      return original(request)
    }
    if (request.member === 'RegisterAgent') {
      bus.calls.push(request)
      return new Promise(() => {})
    }
    return original(request)
  }
  const provider = create_bt({ bus, interval: 1000, now: () => 1000 })
  const started = Date.now()
  await provider.refresh(1000)
  assert.ok(Date.now() - started < 200, 'refresh did not wait for the hanging agent registration')
  assert.equal(provider.menu().subtitle, 'dominux')
  assert.ok(by_more(provider.menu(), `bt:more:${HEADSET}`) !== undefined, 'devices are listed')
  const register = bus.calls.find((request) => request.member === 'RegisterAgent')
  assert.ok(register !== undefined, 'agent registration was started in the background')
  assert.equal(register.interface, AGENT_MANAGER_IFACE)
  assert.equal(register.body[1], 'KeyboardDisplay')
  assert.equal(register.timeout, UI_TIMEOUT_MS)
})

await test('forced menu refresh is stale-while-revalidate and updates when GetManagedObjects lands', async () => {
  const bus = create_bus()
  const original = bus.call
  const gate = deferred()
  bus.call = (request) => {
    if (request.member === 'GetManagedObjects') {
      bus.calls.push(request)
      return gate.promise
    }
    return original(request)
  }
  const provider = create_bt({ bus, interval: 1000, now: () => 1000 })
  const started = Date.now()
  await provider.refresh(1000, true)
  assert.ok(Date.now() - started < 35, 'forced refresh returned without waiting for the slow list')
  assert.equal(provider.menu().subtitle, 'service unavailable')
  gate.resolve([managed()])
  await flush()
  assert.equal(provider.menu().subtitle, 'dominux')
  assert.ok(by_more(provider.menu(), `bt:more:${HEADSET}`) !== undefined)
})

await test('a failed agent registration retries in the background and clears its error', async () => {
  const failure = {
    key: `${AGENT_MANAGER_IFACE}.RegisterAgent`,
    error: named('org.bluez.Error.Failed', 'agent busy'),
  }
  const bus = create_bus({ failures: [failure] })
  let clock = 1000
  const provider = create_bt({ bus, interval: 1, now: () => clock })
  await provider.refresh(clock)
  await flush()
  assert.equal(bus.calls.filter((request) => request.member === 'RegisterAgent').length, 1)
  assert.equal(error_row(provider.menu()).detail, 'pairing: agent busy')
  assert.ok(by_more(provider.menu(), `bt:more:${HEADSET}`) !== undefined, 'devices stay usable')
  clock += 1000
  await provider.refresh(clock)
  await flush()
  assert.equal(bus.calls.filter((request) => request.member === 'RegisterAgent').length, 2)
  const default_agent = bus.calls.find((request) => request.member === 'RequestDefaultAgent')
  assert.ok(default_agent !== undefined)
  assert.deepEqual(default_agent.body, [AGENT_PATH])
  assert.equal(default_agent.timeout, UI_TIMEOUT_MS)
  assert.equal(error_row(provider.menu()), null)
  bus.agent_call('DisplayPasskey', [MOUSE_PATH, 123456, 0])
  const reply = bus.sent.find((message) => message.type === 'method_return')
  assert.ok(reply !== undefined, 'the pairing agent handles prompts after late registration')
})

await test('a dropped bus with a hanging pump does not block refresh', async () => {
  const { bus, provider } = await setup({ interval: 1 })
  bus.connected = false
  bus.pump = () => new Promise(() => {})
  const started = Date.now()
  const raced = await race(provider.refresh(6000), 60)
  assert.equal(raced.timeout, undefined, 'refresh resolved while the bus reconnect pump was pending')
  assert.ok(Date.now() - started < 60)
  assert.equal(raced.value, true)
})

await test('a queued periodic load does not delay a forced refresh', async () => {
  const bus = create_bus()
  const original = bus.call
  const gate = deferred()
  bus.call = (request) => {
    if (request.member === 'GetManagedObjects') {
      bus.calls.push(request)
      return gate.promise
    }
    return original(request)
  }
  let clock = 1000
  const provider = create_bt({ bus, interval: 1000, now: () => clock })
  const periodic = provider.refresh(clock)
  await flush(2)
  const forced = provider.refresh(clock + 1, true)
  const raced = await race(forced, 30)
  assert.equal(raced.timeout, undefined, 'forced refresh did not queue behind the slow periodic load')
  assert.ok(raced.value === true || raced.value === false)
  gate.resolve([managed()])
  await periodic
  await flush()
  assert.ok(by_more(provider.menu(), `bt:more:${HEADSET}`) !== undefined)
})

await test('UI-facing Bluetooth calls carry a short timeout while pair stays long', async () => {
  const { bus, provider } = await setup({ gate_pair: true })
  const get = bus.calls.find((request) => request.member === 'GetManagedObjects')
  assert.ok(get.timeout > 0 && get.timeout <= 2000)
  assert.equal(get.timeout, UI_TIMEOUT_MS)
  const register = bus.calls.find((request) => request.member === 'RegisterAgent')
  assert.ok(register.timeout > 0 && register.timeout <= 2000)
  await provider.act('scan:start')
  const filter = bus.calls.find((request) => request.member === 'SetDiscoveryFilter')
  assert.equal(filter.interface, ADAPTER_IFACE)
  assert.equal(filter.timeout, UI_TIMEOUT_MS)
  const start = bus.calls.find((request) => request.member === 'StartDiscovery')
  assert.equal(start.timeout, UI_TIMEOUT_MS)
  await provider.act(`device:pair:${MOUSE}`)
  const pair = bus.calls.find((request) => request.member === 'Pair')
  assert.equal(pair.timeout, 25000)
  bus.release_pair()
})
