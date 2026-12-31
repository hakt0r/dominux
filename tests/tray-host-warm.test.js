import { assert, test } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { bt_model, fake_popup, host_of, kind_calls, net_model, without_seq } from './tray-host-helpers.js'

const flush = async (rounds = 24) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

const listed_registry = (menu_of = (id) => (id === 'bt' ? bt_model() : net_model())) => ({
  list: Object.freeze([{ id: 'net' }, { id: 'bt' }]),
  menu: menu_of,
  act: async () => true,
})

const prewarmed = async (options = {}) => {
  const popup = fake_popup()
  const host = create_host({ registry: listed_registry(), popup, ...options })
  await host.warm('net')
  await host.warm('bt')
  await flush()
  return { popup, host }
}

const prefetched_titles = (popup) =>
  kind_calls(popup, 'prefetch').map((call) => {
    const match = /<title>([^<]*)</.exec(call[1])
    return match === null ? '' : match[1]
  })

test('menus stay cold until hovered or warmed', async () => {
  const popup = fake_popup()
  const host = create_host({ registry: listed_registry(), popup })
  await flush()
  assert.equal(kind_calls(popup, 'prefetch').length, 0)
  assert.equal(await host.warm('net'), true)
  assert.deepEqual(prefetched_titles(popup), ['Network'])
  await host.warm('bt')
  assert.deepEqual(prefetched_titles(popup).sort(), ['Bluetooth', 'Network'])
  const net = kind_calls(popup, 'prefetch').find((call) => call[1].includes('<title>Network</title>'))
  assert.ok(net[2] > 0 && net[3] > 0)
})

test('a prewarmed menu opens without a second prefetch or wait', async () => {
  const { popup, host } = await prewarmed({ milli: 2000 })
  const net = kind_calls(popup, 'prefetch').find((call) => call[1].includes('<title>Network</title>'))
  const before = kind_calls(popup, 'prefetch').length
  assert.equal(await host.open('net', 40, 24), 'net')
  assert.equal(kind_calls(popup, 'prefetch').length, before)
  const opened = kind_calls(popup, 'open')[0][1]
  assert.equal(without_seq(opened.document), without_seq(net[1]))
  assert.equal(opened.width, net[2])
  assert.equal(opened.height, net[3])
})

test('a provider state change refreshes its warmed document in the background', async () => {
  let clock = 0
  let version = 1
  const registry = {
    list: Object.freeze([{ id: 'net' }, { id: 'bt' }]),
    menu: (id) =>
      id === 'net'
        ? { ...net_model(), title: `Network ${version}` }
        : bt_model(),
    act: async () => true,
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup, now: () => clock })
  await host.warm('net')
  await flush()
  version = 2
  clock += 2000
  assert.equal(await host.poll(), null)
  await flush()
  assert.ok(kind_calls(popup, 'prefetch').some((call) => call[1].includes('Network 2')))
  const before = kind_calls(popup, 'prefetch').length
  assert.equal(await host.open('net', 40, 24), 'net')
  assert.equal(kind_calls(popup, 'prefetch').length, before)
  assert.ok(kind_calls(popup, 'open')[0][1].document.includes('Network 2'))
})

test('warming a changed menu refreshes it and an unchanged warm is a no-op', async () => {
  let version = 1
  const popup = fake_popup()
  const registry = {
    list: Object.freeze(['net']),
    menu: () => ({ ...net_model(), title: `Network ${version}` }),
    act: async () => true,
  }
  const host = create_host({ registry, popup })
  await flush()
  assert.equal(kind_calls(popup, 'prefetch').length, 0)
  assert.equal(await host.warm('net'), true)
  assert.equal(kind_calls(popup, 'prefetch').length, 1)
  assert.equal(await host.warm('net'), true)
  assert.equal(kind_calls(popup, 'prefetch').length, 1)
  version = 2
  assert.equal(await host.warm('net'), true)
  assert.equal(kind_calls(popup, 'prefetch').length, 2)
  assert.ok(kind_calls(popup, 'prefetch').at(-1)[1].includes('Network 2'))
})

test('a provider change listener refreshes warmed menus immediately', async () => {
  let listener = null
  let title = 'Network 1'
  const registry = {
    list: Object.freeze(['net']),
    menu: () => ({ ...net_model(), title }),
    act: async () => true,
    on_change: (handler) => {
      listener = handler
      return () => {}
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.warm('net')
  await flush()
  title = 'Network 2'
  listener()
  await flush()
  assert.ok(kind_calls(popup, 'prefetch').some((call) => call[1].includes('Network 2')))
})

test('a provider change while the menu is open re-renders it in place', async () => {
  let listener = null
  let title = 'Network 1'
  const registry = {
    list: Object.freeze(['net']),
    menu: () => ({ ...net_model(), title }),
    act: async () => true,
    on_change: (handler) => {
      listener = handler
      return () => {}
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  title = 'Network 2'
  listener()
  await flush()
  const updates = kind_calls(popup, 'update')
  assert.equal(updates.length, 1)
  assert.ok(updates[0][1].includes('Network 2'))
})

test('a cold menu without a provider list still prefetches before opening', async () => {
  const popup = fake_popup()
  const host = host_of(popup)
  await host.open('net', 40, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  const before = kind_calls(popup, 'prefetch').find((call) => call[1] === opened.document)
  assert.ok(before !== undefined)
  assert.equal(before[2], opened.width)
  assert.equal(before[3], opened.height)
})
