import { assert, test } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { item, menu, section } from '../src/tray/provider.js'

const flush = async (rounds = 24) => {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve()
}

const model_of = (title) => menu({ title, sections: [section('', [item({ action: 'a', label: 'A' })])] })

const fake_popup = () => {
  const calls = []
  const inbox = []
  const handle = () => ({
    async update(document) {
      calls.push(['update', document])
      return true
    },
    async move(box) {
      calls.push(['move', box])
      return true
    },
    async poll() {
      return inbox.shift() ?? null
    },
    async close() {
      calls.push(['close'])
      return true
    },
  })
  return {
    calls,
    inbox,
    async open(box) {
      calls.push(['open', box])
      return handle()
    },
    async prefetch() {
      return true
    },
  }
}

test('a provider menu re-renders in place when a poll sees a changed model', async () => {
  let version = 1
  const registry = {
    menu: (id) => (id === 'net' ? model_of(`Network ${version}`) : null),
    refresh_one: async () => true,
    act: async () => true,
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  assert.equal(popup.calls.filter(([name]) => name === 'update').length, 0)
  version = 2
  await host.poll()
  await flush()
  const updates = popup.calls.filter(([name]) => name === 'update')
  assert.equal(updates.length, 1)
  assert.ok(updates[0][1].includes('Network 2'))
  assert.equal(popup.calls.filter(([name]) => name === 'open').length, 1)
  await host.close()
})

test('menu_proxy lists provider and SNI ids for prewarming', () => {
  const providers = [{ id: 'net' }, { id: 'bt' }]
  const menus = new Map([['org.example.Item:/StatusNotifierItem', model_of('One')]])
  const proxy = create_menu_proxy({
    registry: { list: providers, has: (id) => id === 'net' || id === 'bt', menu: () => null, act: async () => false },
    sni_menus: menus,
    watcher_of: () => null,
  })
  assert.deepEqual(
    proxy.list.map((entry) => (typeof entry === 'object' ? entry.id : entry)),
    ['net', 'bt', 'org.example.Item:/StatusNotifierItem'],
  )
})

test('menu_proxy only refetches an SNI menu when the client reports dirty', async () => {
  let dirty = false
  let fetches = 0
  const menus = new Map([['key', model_of('One')]])
  const watcher = {
    menu_dirty: () => dirty,
    async menu_for() {
      fetches += 1
      return model_of(`Fetch ${fetches}`)
    },
    async select() {
      return true
    },
  }
  const proxy = create_menu_proxy({
    registry: { has: () => false, menu: () => null, act: async () => false },
    sni_menus: menus,
    watcher_of: () => watcher,
  })
  assert.equal(await proxy.refresh_one('key'), false)
  assert.equal(fetches, 0)
  assert.equal(proxy.menu('key').title, 'One')
  dirty = true
  assert.equal(await proxy.refresh_one('key'), menus.get('key'))
  assert.equal(fetches, 1)
  assert.equal(proxy.menu('key').title, 'Fetch 1')
})
