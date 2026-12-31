// bt pending/optimistic model — adapter and device operations overlay desired
// state and progress detail, duplicate activation is suppressed, errors clear
// on the next success and the host stays responsive during slow actions.

import { assert, test } from 'test:runner'
import { create_bt } from '../src/tray/bt/index.js'
import { create_host } from '../src/tray/host.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { create_registry } from '../src/tray/registry.js'
import { ADAPTER_IFACE, DEVICE_IFACE, PROPERTIES } from '../src/tray/bt/bluez.js'
import { fake_popup, kind_calls } from './tray-host-helpers.js'
import {
  by_action,
  by_more,
  create_bus,
  dialog_item,
  flat,
  KEYBOARD,
  MOUSE,
  named,
  setup,
  v,
} from './tray-bt-helpers.js'

const deferred = () => {
  let resolve = null
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const flush = async (rounds = 32) => {
  for (let step = 0; step < rounds; step += 1) await Promise.resolve()
}
const defer_bus = (bus) => {
  const original = bus.call
  const waiting = []
  bus.call = (request) => {
    const at = waiting.findIndex((entry) => entry.match(request))
    if (at < 0) return original(request)
    const entry = waiting.splice(at, 1)[0]
    entry.request = request
    bus.calls.push(request)
    return entry.promise
  }
  return (match) => {
    const gate = deferred()
    const entry = { match, promise: gate.promise, request: null }
    waiting.push(entry)
    return {
      resolve: (value) => gate.resolve(value),
      get seen() {
        return entry.request !== null
      },
      get request() {
        return entry.request
      },
      promise: gate.promise,
    }
  }
}
const is_set = (name) => (request) => request.member === 'Set' && request.body?.[1] === name
const error_row = (model) => flat(model).find((entry) => entry.label === 'Action failed') ?? null

test('power pending is optimistic, duplicate activation is suppressed and completion clears it', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const powered = defer(is_set('Powered'))
  const { provider } = await setup({ bus })
  const first = provider.act('power:on')
  const toggle = by_action(provider.menu(), 'power:off')
  assert.equal(toggle.checked, true, 'the toggle reflects the desired power state')
  assert.equal(toggle.pending, true, 'the power row is pending')
  assert.equal(toggle.detail, 'starting…')
  assert.equal(await provider.act('power:on'), true, 'a duplicate action is accepted without another call')
  await flush()
  assert.equal(powered.seen, true)
  assert.equal(bus.calls.filter((request) => is_set('Powered')(request)).length, 1)
  powered.resolve([])
  assert.equal(await first, true)
  const done = by_action(provider.menu(), 'power:off')
  assert.equal(done.pending, undefined)
  assert.equal(done.checked, true)
  assert.equal(done.detail, 'enabled')
})

test('failed actions set last_error and roll back; the next success clears it', async () => {
  const failure = { key: `${PROPERTIES}.Set`, error: named('org.bluez.Error.Failed', 'adapter busy') }
  const { provider } = await setup({ failures: [failure] })
  assert.equal(await provider.act('power:off'), false)
  const toggle = by_action(provider.menu(), 'power:off')
  assert.equal(toggle.checked, true, 'the failed power-off rolled back to on')
  assert.equal(toggle.pending, undefined)
  assert.equal(error_row(provider.menu()).detail, 'adapter busy')
  assert.equal(await provider.act('power:off'), true)
  const done = by_action(provider.menu(), 'power:on')
  assert.equal(done.checked, false, 'the later power-off succeeded')
  assert.equal(error_row(provider.menu()), null, 'success clears the stale action error')
})

test('discoverable marks its toggle pending with desired state and detail', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const visible = defer(is_set('Discoverable'))
  const { provider } = await setup({ bus })
  const acted = provider.act('discoverable:on')
  const pending = by_action(provider.menu(), 'discoverable:off')
  assert.equal(pending.checked, true)
  assert.equal(pending.pending, true)
  assert.equal(pending.detail, 'updating…')
  await flush()
  visible.resolve([])
  assert.equal(await acted, true)
  const done = by_action(provider.menu(), 'discoverable:off')
  assert.equal(done.pending, undefined)
  assert.equal(done.detail, 'visible to nearby devices')
})

test('scan start/stop show pending details and idempotent discovery errors succeed', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const filtered = defer((request) => request.member === 'SetDiscoveryFilter')
  const { provider } = await setup({ bus })
  const starting = provider.act('scan:start')
  const scanning = by_action(provider.menu(), 'scan:stop')
  assert.equal(scanning.pending, true)
  assert.equal(scanning.detail, 'starting…')
  await flush()
  filtered.resolve([])
  assert.equal(await starting, true)
  const started = by_action(provider.menu(), 'scan:stop')
  assert.equal(started.pending, undefined)
  assert.equal(started.detail, 'searching for devices')
  const stopping_gate = defer((request) => request.member === 'StopDiscovery')
  const stopping = provider.act('scan:stop')
  const stopping_row = by_action(provider.menu(), 'scan:start')
  assert.equal(stopping_row.pending, true)
  assert.equal(stopping_row.detail, 'stopping…')
  await flush()
  stopping_gate.resolve([])
  assert.equal(await stopping, true)
  assert.equal(by_action(provider.menu(), 'scan:start').pending, undefined)

  const idempotent_bus = create_bus({
    failures: [
      { key: `${ADAPTER_IFACE}.StartDiscovery`, error: named('org.bluez.Error.AlreadyExists') },
      { key: `${ADAPTER_IFACE}.StopDiscovery`, error: named('org.bluez.Error.InProgress') },
    ],
  })
  const idempotent = await setup({ bus: idempotent_bus })
  assert.equal(await idempotent.provider.act('scan:start'), true)
  assert.equal(by_action(idempotent.provider.menu(), 'scan:stop').pending, undefined)
  assert.equal(await idempotent.provider.act('scan:stop'), true)
  assert.equal(by_action(idempotent.provider.menu(), 'scan:start').pending, undefined)
})

test('a discovery filter error surfaces on the menu and clears pending', async () => {
  const failure = {
    key: `${ADAPTER_IFACE}.SetDiscoveryFilter`,
    error: named('org.bluez.Error.NotSupported', 'filter rejected'),
  }
  const { provider } = await setup({ failures: [failure] })
  assert.equal(await provider.act('scan:start'), false)
  assert.equal(error_row(provider.menu()).detail, 'not supported')
  const row = by_action(provider.menu(), 'scan:start')
  assert.equal(row.pending, undefined)
  assert.equal(row.detail, 'find nearby devices')
})

test('trust, rename and remove overlay optimistic rows and pending details', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const { provider } = await setup({ bus })
  await provider.act(`bt:more:${KEYBOARD}`)

  const trusted = defer(is_set('Trusted'))
  const trust_act = provider.act(`device:${KEYBOARD}:trust`)
  const trust_row = by_action(provider.menu(), `device:${KEYBOARD}:trust`)
  assert.equal(trust_row.checked, false)
  assert.equal(trust_row.pending, true)
  assert.equal(trust_row.detail, 'updating…')
  await flush()
  trusted.resolve([])
  assert.equal(await trust_act, true)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:trust`).pending, undefined)

  await provider.act(`device:${KEYBOARD}:rename`)
  assert.ok(dialog_item(provider.menu()) !== null)
  const alias = defer(is_set('Alias'))
  const rename_act = provider.act('bt:rename-submit', { alias: '  Board  ' })
  assert.equal(dialog_item(provider.menu()), undefined)
  const rename_row = by_action(provider.menu(), `device:${KEYBOARD}:rename`)
  assert.equal(rename_row.pending, true)
  assert.equal(rename_row.detail, 'renaming…')
  assert.equal(provider.menu().sections.some((entry) => entry.title === 'Board'), true)
  await flush()
  alias.resolve([])
  assert.equal(await rename_act, true)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:rename`).pending, undefined)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:rename`).detail, '')

  const removed = defer((request) => request.member === 'RemoveDevice')
  const remove_act = provider.act(`device:${KEYBOARD}:remove`)
  const remove_row = by_action(provider.menu(), `device:${KEYBOARD}:remove`)
  assert.equal(remove_row.pending, true)
  assert.equal(remove_row.detail, 'removing…')
  const device_row = by_more(provider.menu(), `bt:more:${KEYBOARD}`)
  assert.equal(device_row.pending, true)
  assert.equal(device_row.detail, 'removing…')
  await flush()
  removed.resolve([])
  assert.equal(await remove_act, true)
  assert.equal(by_action(provider.menu(), `device:${KEYBOARD}:connect`), undefined)
})

test('already paired connects show connecting, suppress duplicates and clear on completion', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const connect = defer((request) => request.interface === DEVICE_IFACE && request.member === 'Connect')
  const { provider } = await setup({ bus })
  const acted = await provider.act(`device:${KEYBOARD}:connect`)
  assert.equal(acted, true)
  assert.equal(connect.seen, true)
  const pending = by_action(provider.menu(), `device:${KEYBOARD}:connect`)
  assert.equal(pending.pending, true)
  assert.equal(pending.detail, 'connecting')
  assert.equal(await provider.act(`device:${KEYBOARD}:connect`), true, 'duplicate connect is accepted')
  await flush()
  assert.equal(bus.calls.filter((request) => request.member === 'Connect').length, 1)
  connect.resolve([])
  await flush(64)
  const done = by_action(provider.menu(), `device:${KEYBOARD}:disconnect`)
  assert.ok(done !== undefined, 'the device is connected after completion')
  assert.equal(done.detail, 'connected')
  assert.equal(done.pending, undefined)
})

test('unpaired pair shows pairing progress in the row and context action', async () => {
  const { bus, provider } = await setup({ gate_pair: true })
  assert.equal(await provider.act(`device:pair:${MOUSE}`), true)
  const row = by_action(provider.menu(), `device:pair:${MOUSE}`)
  assert.equal(row.pending, true)
  assert.equal(row.detail, 'pairing')
  await provider.act(`bt:more:${MOUSE}`)
  const context = provider.menu().sections.find((entry) => entry.title === 'Travel Mouse')
  assert.ok(context !== undefined)
  assert.equal(context.items[0].action, `device:${MOUSE}:pair`)
  assert.equal(context.items[0].detail, 'pairing')
  assert.equal(context.items[0].pending, true)
  bus.release_pair()
  await flush(64)
  assert.equal(by_more(provider.menu(), `bt:more:${MOUSE}`).detail, 'connected')
})

test('dismiss does not await stop_discovery', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const stop = defer((request) => request.interface === ADAPTER_IFACE && request.member === 'StopDiscovery')
  const { provider } = await setup({ bus })
  bus.signal('PropertiesChanged', [ADAPTER_IFACE, new Map([['Discovering', v('b', true)]]), []])
  const started = Date.now()
  const result = await Promise.race([
    provider.act('nav:back'),
    new Promise((resolve) => setTimeout(() => resolve('blocked'), 100)),
  ])
  assert.notEqual(result, 'blocked', 'dismiss returned without waiting for discovery stop')
  assert.equal(result, true)
  assert.ok(Date.now() - started < 100)
  await flush()
  assert.equal(stop.seen, true)
  stop.resolve([])
  await flush()
})

test('a failed pair reports an action error and the next success clears it', async () => {
  const failure = { key: `${DEVICE_IFACE}.Pair`, error: named('org.bluez.Error.AuthenticationFailed') }
  const { provider } = await setup({ failures: [failure] })
  await provider.act(`device:pair:${MOUSE}`)
  const row = by_action(provider.menu(), `device:pair:${MOUSE}`)
  assert.equal(row.detail, 'failed: authentication failed')
  assert.equal(row.tone, 'bad')
  assert.equal(row.pending, undefined)
  assert.equal(error_row(provider.menu()).detail, 'authentication failed')
  assert.equal(await provider.act(`device:${MOUSE}:trust`), true)
  assert.equal(error_row(provider.menu()), null)
})

test('host renders pending Bluetooth rows and accepts a distinct action while slow work runs', async () => {
  const bus = create_bus()
  const defer = defer_bus(bus)
  const trust = defer(is_set('Trusted'))
  const { provider } = await setup({ bus, interval: 1000 })
  const registry = create_registry([provider])
  const proxy = create_menu_proxy({ registry, sni_menus: new Map(), watcher_of: () => null })
  const popup = fake_popup()
  const host = create_host({ registry: proxy, popup })
  await host.open('bt', 40, 24)
  await flush(24)
  popup.inbox.push({ type: 'action', action: `device:${KEYBOARD}:trust`, menu: 'bt', action_id: 'trust-1' })
  await host.poll()
  await flush(64)
  const pending_update = kind_calls(popup, 'update').at(-1)?.[1] ?? ''
  assert.ok(pending_update.includes('aria-busy="true"'), 'the pending device row is rendered')
  assert.ok(pending_update.includes('updating…'), 'progress detail is rendered')
  popup.inbox.push({ type: 'action', action: 'discoverable:on', menu: 'bt', action_id: 'discoverable-1' })
  await host.poll()
  await flush(64)
  assert.ok(bus.calls.some((request) => is_set('Discoverable')(request)), 'the distinct action reached the backend')
  await flush(64)
  assert.equal(flat(provider.menu()).some((entry) => entry.action === 'discoverable:on'), false)
  trust.resolve([])
  await flush(96)
  const final = kind_calls(popup, 'update').at(-1)?.[1] ?? ''
  assert.equal(final.includes('aria-busy="true"'), false, 'pending clears when the slow action completes')
  await host.close()
})
