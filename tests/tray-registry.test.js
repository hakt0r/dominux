import { assert, test } from 'test:runner'
import { create_registry } from '../src/tray/registry.js'
import { create_change_signal, create_provider, menu } from '../src/tray/provider.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { create_host } from '../src/tray/host.js'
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

const provider_of = (id, options = {}) =>
  create_provider({
    id,
    title: id,
    interval: 1000,
    element: () => ({ text: id, tone: 'text' }),
    menu: () => menu({ title: id, sections: [] }),
    ...options,
  })

test('registry poll starts every provider at once and announces only changed elements', async () => {
  const gates = [deferred(), deferred()]
  const texts = ['a', 'b']
  const started = []
  const providers = ['net', 'bt'].map((id, index) =>
    provider_of(id, {
      update: async () => {
        started.push(id)
        await gates[index].promise
        texts[index] = `ready-${id}`
      },
      element: () => ({ text: texts[index], tone: 'text' }),
    })
  )
  const registry = create_registry(providers)
  const changed = []
  registry.on_change((id) => changed.push(id))
  const polled = registry.poll(1000)
  assert.deepEqual(started, [], 'poll does not block its caller')
  await flush()
  assert.deepEqual(started, ['net', 'bt'], 'all providers start concurrently')
  gates[0].resolve(true)
  await flush()
  assert.deepEqual(changed, ['net'])
  gates[1].resolve(true)
  await polled
  await flush()
  assert.deepEqual([...changed].sort(), ['bt', 'net'])
  assert.deepEqual(registry.elements().map((element) => element.text), ['ready-net', 'ready-bt'])
  await registry.poll(2000)
  await flush()
  assert.equal(changed.length, 2, 'an unchanged element is not announced again')
})

test('registry poll does not overlap an in-flight provider refresh', async () => {
  const gate = deferred()
  let calls = 0
  const provider = provider_of('net', {
    update: async () => {
      calls += 1
      await gate.promise
    },
  })
  const registry = create_registry([provider])
  const first = registry.poll(1000)
  await flush()
  assert.equal(calls, 1)
  const second = registry.poll(2000)
  assert.equal(calls, 1, 'the tick does not start a concurrent update')
  gate.resolve(true)
  await Promise.all([first, second])
  assert.equal(calls, 2, 'the queued tick ran once after the first update')
})

test('registry refresh_one forces only the named provider', async () => {
  const calls = []
  const provider_of_id = (id) =>
    provider_of(id, {
      interval: 10000,
      update: async () => calls.push(id),
    })
  const registry = create_registry([provider_of_id('net'), provider_of_id('bt')])
  await registry.poll(1000)
  assert.deepEqual(calls, ['net', 'bt'])
  assert.equal(await registry.refresh_one('net', 1001), true)
  assert.deepEqual(calls, ['net', 'bt', 'net'])
  assert.equal(await registry.refresh_one('missing', 1002), false)
  assert.deepEqual(calls, ['net', 'bt', 'net'])
})

test('registry.act reports acceptance immediately and announces when a slow action settles', async () => {
  const gate = deferred()
  let title = 'Network 1'
  const provider = provider_of('net', {
    interval: 10000,
    update: async () => {},
    act: async () => {
      await gate.promise
      title = 'Network 2'
    },
    menu: () => menu({ title, sections: [] }),
  })
  const registry = create_registry([provider])
  const changed = []
  registry.on_change((id) => changed.push(id))
  assert.equal(registry.act('net', 'go'), true)
  await flush()
  assert.deepEqual(changed, [], 'the slow action has not announced yet')
  gate.resolve(true)
  await flush()
  assert.deepEqual(changed, ['net'])
  assert.equal(registry.menu('net').title, 'Network 2')
})

test('registry.act never throws and reports missing providers', () => {
  const provider = provider_of('net', {
    act: () => {
      throw new Error('boom')
    },
  })
  const registry = create_registry([provider])
  assert.equal(registry.act('missing', 'go'), false)
  assert.equal(registry.act('net', 'go'), false)
  const no_provider_act = provider_of('net2')
  assert.equal(create_registry([no_provider_act]).act('net2', 'go'), false)
})

test('provider change signals and registry.notify refresh open menus through on_change', async () => {
  const signal = create_change_signal()
  let title = 'Network 1'
  const provider = {
    id: 'net',
    title: 'Network',
    interval: 10000,
    refresh: async () => false,
    element: () => ({ text: 'net', tone: 'text' }),
    menu: () => menu({ title, sections: [] }),
    act: () => true,
    on_change: signal.on_change,
  }
  const registry = create_registry([provider])
  const changed = []
  registry.on_change((id) => changed.push(id))
  title = 'Network 2'
  signal.notify()
  await flush()
  assert.deepEqual(changed, ['net'])
  title = 'Network 3'
  assert.equal(registry.notify('net'), true)
  await flush()
  assert.deepEqual(changed, ['net', 'net'])
  assert.equal(registry.notify('missing'), false)
})

test('opening a menu refreshes its provider in the background without delaying the menu', async () => {
  const gate = deferred()
  let title = 'Network'
  let calls = 0
  const provider = provider_of('net', {
    interval: 10000,
    update: async () => {
      calls += 1
      await gate.promise
      title = 'Network live'
    },
    menu: () => menu({ title, sections: [] }),
  })
  const registry = create_registry([provider])
  const proxy = create_menu_proxy({ registry, sni_menus: new Map(), watcher_of: () => null })
  const popup = fake_popup()
  const host = create_host({ registry: proxy, popup })
  assert.equal(await host.open('net', 40, 24), 'net')
  await flush()
  assert.equal(calls, 1, 'the menu open forced a refresh')
  assert.equal(kind_calls(popup, 'open').length, 1)
  assert.ok(kind_calls(popup, 'open')[0][1].document.includes('<title>Network</title>'))
  assert.ok(!kind_calls(popup, 'open')[0][1].document.includes('Network live'))
  gate.resolve(true)
  await flush(40)
  const updates = kind_calls(popup, 'update')
  assert.ok(updates.length >= 1, 'the open menu rerendered after the refresh')
  assert.ok(updates.at(-1)[1].includes('Network live'))
  await host.close()
})
