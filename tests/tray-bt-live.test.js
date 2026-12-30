import { assert, test } from 'test:runner'
import { create_backend } from '../src/tray/bt/backend.js'
import { create_bt } from '../src/tray/bt/index.js'
import { ADAPTER_IFACE, DEVICE_IFACE } from '../src/tray/bt/bluez.js'
import { create_host } from '../src/tray/host.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { create_registry } from '../src/tray/registry.js'
import { fake_popup, kind_calls } from './tray-host-helpers.js'
import { by_action, create_bus, MOUSE, MOUSE_PATH, setup, v } from './tray-bt-helpers.js'

const flush = async (rounds = 24) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

const spy_pump = (bus) => {
  const calls = []
  const pump = bus.pump
  bus.pump = async (options) => {
    calls.push(options ?? null)
    return pump(options)
  }
  return calls
}

const prop = (name, value, signature = 'b') => new Map([[name, v(signature, value)]])

await test('backend emits one change per real property update and ignores identical repeats', async () => {
  const bus = create_bus()
  let changes = 0
  const backend = create_backend({
    bus,
    now: () => 1000,
    on_change: () => {
      changes += 1
    },
  })
  assert.equal(await backend.start(), true)
  assert.equal(changes, 0)
  bus.signal('PropertiesChanged', [DEVICE_IFACE, prop('RSSI', -33, 'n'), []], MOUSE_PATH)
  assert.equal(changes, 1)
  bus.signal('PropertiesChanged', [DEVICE_IFACE, prop('RSSI', -33, 'n'), []], MOUSE_PATH)
  assert.equal(changes, 1)
  bus.signal('PropertiesChanged', [DEVICE_IFACE, prop('RSSI', -34, 'n'), []], MOUSE_PATH)
  assert.equal(changes, 2)
})

await test('a dirty signal bypasses the refresh interval and is coalesced into one pump', async () => {
  const bus = create_bus()
  const pumps = spy_pump(bus)
  let clock = 1000
  const provider = create_bt({ bus, interval: 1000, now: () => clock })
  await provider.refresh(clock)
  assert.equal(pumps.length, 1)
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, prop('Discoverable', false), []])
  await provider.refresh(clock + 1)
  assert.equal(pumps.length, 1, 'unchanged state does not dirty the provider')
  bus.signal('PropertiesChanged', [DEVICE_IFACE, prop('Connected', true), []], MOUSE_PATH)
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, prop('Discoverable', true), []])
  await provider.refresh(clock + 2)
  assert.equal(pumps.length, 2, 'one refresh processes both queued updates')
  assert.equal(by_action(provider.menu(), 'discoverable:off').checked, true)
  assert.equal(by_action(provider.menu(), `device:${MOUSE}:disconnect`) !== undefined, true)
})

await test('force refreshes bypass the interval while clean refreshes still wait', async () => {
  const bus = create_bus()
  const pumps = spy_pump(bus)
  let clock = 1000
  const provider = create_bt({ bus, interval: 1000, now: () => clock })
  await provider.refresh(clock)
  await provider.refresh(clock + 1)
  assert.equal(pumps.length, 1)
  await provider.refresh(clock + 2, true)
  assert.equal(pumps.length, 2)
})

await test('a signal updates an open Bluetooth menu on the next host poll', async () => {
  const bus = create_bus()
  const pumps = spy_pump(bus)
  let clock = 1000
  const provider = create_bt({ bus, interval: 1000, now: () => clock })
  await provider.refresh(clock)
  const registry = create_registry([provider])
  const proxy = create_menu_proxy({
    registry,
    sni_menus: new Map(),
    watcher_of: () => null,
  })
  const popup = fake_popup()
  const host = create_host({ registry: proxy, popup })
  await host.open('bt', 40, 24)
  assert.equal(pumps.length, 2, 'opening the menu forces a refresh')
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, prop('Discoverable', true), []])
  await host.poll()
  await flush()
  const updates = kind_calls(popup, 'update')
  assert.ok(updates.length >= 1, 'the open menu rerendered without a user action')
  assert.ok(updates.at(-1)[1].includes('visible to nearby devices'))
  await host.close()
})

await test('the device context and its Pair action render near the top, not last', async () => {
  const bus = create_bus()
  const { provider } = await setup({ bus, interval: 1000 })
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, prop('Discovering', true), []])
  await provider.act(`bt:more:${MOUSE}`)
  const sections = provider.menu().sections
  const context = sections.findIndex((entry) => entry.title === 'Travel Mouse')
  assert.equal(context, 1, 'context sits directly under the adapter controls')
  assert.ok(context < sections.findIndex((entry) => entry.title === 'Devices'))
  assert.ok(context < sections.findIndex((entry) => entry.title === 'Nearby devices'))
  assert.equal(sections[context].items[0].action, `device:${MOUSE}:pair`)
  assert.equal(sections[context].items[0].label, 'Pair')
})
