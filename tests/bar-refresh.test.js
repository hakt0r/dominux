import { assert, test } from 'test:runner'
import { create_provider, menu } from '../src/tray/provider.js'
import { create_registry } from '../src/tray/registry.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { create_host } from '../src/tray/host.js'
import { PROVIDER_POLL_MS, poll_providers } from '../src/bar/panel/support.js'
import { tray_bar } from './bar-helpers.js'
import { fake_popup, kind_calls } from './tray-host-helpers.js'

const deferred = () => {
  let resolve = null
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const flush = async (rounds = 24) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

const net_provider = (options = {}) =>
  create_provider({
    id: 'net',
    title: 'Network',
    interval: 1000,
    element: () => ({ text: 'net', tone: 'accent' }),
    menu: () => menu({ title: 'Network', sections: [] }),
    ...options,
  })

test('bar.update reads provider elements without awaiting registry.refresh', async () => {
  let refreshes = 0
  const registry = {
    elements: () => [{ id: 'net', text: 'net', tone: 'accent', title: 'Network' }],
    refresh: async () => {
      refreshes += 1
      return 0
    },
  }
  const bar = await tray_bar({ registry })
  const model = await bar.update()
  assert.equal(refreshes, 0)
  assert.equal(model.elements[0].id, 'net')
})

test('a hanging provider refresh never blocks bar.update, the first frame, host.poll or clicks', async () => {
  const gate = deferred()
  let calls = 0
  const provider = net_provider({
    update: async () => {
      calls += 1
      await gate.promise
    },
  })
  const registry = create_registry([provider])
  const clicks = []
  const bar = await tray_bar({
    registry,
    on_element: (id, x, y) => clicks.push([id, x, y]),
  })
  const polled = registry.poll(1000)
  await flush()
  assert.equal(calls, 1, 'the background refresh started')
  const model = await bar.update()
  assert.equal(model.elements[0].text, 'net')
  assert.equal((await bar.frame(1)).length, 960 * 24 * 4)
  const slot = bar.layout().slots.find((entry) => entry.id === 'net')
  assert.deepEqual(bar.click(slot.x + 1, 11), { kind: 'provider', id: 'net' })
  assert.deepEqual(clicks, [['net', slot.x + 1, 11]])
  const proxy = create_menu_proxy({ registry, sni_menus: new Map(), watcher_of: () => null })
  const popup = fake_popup()
  const host = create_host({ registry: proxy, popup })
  assert.equal(await host.open('net', 40, 24), 'net')
  assert.equal(await host.poll(), null)
  assert.equal(kind_calls(popup, 'open').length, 1)
  gate.resolve(true)
  await polled
  await flush()
  await host.close()
})

test('a background refresh that changes an element updates and repaints the bar', async () => {
  const gate = deferred()
  let text = 'a'
  let calls = 0
  const provider = net_provider({
    update: async () => {
      calls += 1
      await gate.promise
      text = 'net ready'
    },
    element: () => ({ text, tone: 'accent' }),
  })
  const registry = create_registry([provider])
  let changes = 0
  registry.on_change(() => {
    changes += 1
  })
  const bar = await tray_bar({ registry })
  await bar.update()
  const before = bar.layout().slots.find((entry) => entry.id === 'net').width
  const polled = registry.poll(1000)
  await flush()
  assert.equal(calls, 1)
  gate.resolve(true)
  await polled
  await flush()
  assert.equal(changes, 1, 'one notification for one changed element')
  assert.equal(bar.model.elements[0].text, 'net ready', 'the bar adopted the element without a sensor tick')
  const after = bar.layout().slots.find((entry) => entry.id === 'net').width
  assert.ok(after > before, 'the layout rebuilt for the wider provider slot')
  assert.equal((await bar.frame(1)).length, 960 * 24 * 4)
})

test('poll_providers kicks a background poll immediately and throttles the schedule', async () => {
  const gate = deferred()
  let polls = 0
  let last = 0
  const registry = {
    poll: (now) => {
      polls += 1
      last = now
      return gate.promise
    },
  }
  const started = poll_providers(registry, null, 1000)
  assert.equal(started, 1000)
  assert.equal(polls, 1, 'the poll is kicked without being awaited')
  assert.equal(poll_providers(registry, started, 1000 + PROVIDER_POLL_MS - 1), started)
  assert.equal(polls, 1)
  assert.equal(poll_providers(registry, started, 1000 + PROVIDER_POLL_MS), 1000 + PROVIDER_POLL_MS)
  assert.equal(polls, 2)
  assert.equal(last, 1000 + PROVIDER_POLL_MS)
  assert.equal(poll_providers(null, 1000 + PROVIDER_POLL_MS, 9999), 1000 + PROVIDER_POLL_MS)
  gate.resolve(true)
  await gate.promise
})
