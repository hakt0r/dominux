import { assert, test } from 'test:runner'
import { create_embedded_backend, create_tray_backend, icon_hash } from '../src/tray/backend.js'
import { item, menu, section } from '../src/tray/provider.js'

const first_menu = () => menu({ title: 'M1', sections: [section('', [item({ action: 'menu:1', label: 'One' })])] })
const second_menu = () =>
  menu({
    title: 'M2',
    sections: [section('', [item({ action: 'menu:1', label: 'One', checked: true, kind: 'toggle' })])],
  })

const fake_watcher = () => {
  const calls = []
  const box = { items: [], menu: first_menu(), after_select: false, pump_error: null, started: 0, stopped: 0 }
  box.items = [{
    key: 'org.example.Item:/StatusNotifierItem',
    id: 'item',
    title: 'Item',
    status: 'NeedsAttention',
    icon: { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) },
    glyph: '',
    item_is_menu: true,
    menu_available: true,
    tooltip: 'Tip',
  }]
  const watcher = {
    calls,
    box,
    async start() {
      box.started += 1
      return true
    },
    async stop() {
      box.stopped += 1
      return true
    },
    items: () => box.items,
    record: (key) => box.items.find((entry) => entry.key === key) ?? null,
    async pump() {
      calls.push(['pump'])
      if (box.pump_error !== null) throw box.pump_error
      return 1
    },
    async menu_for(key) {
      calls.push(['menu_for', key])
      return box.after_select ? second_menu() : box.menu
    },
    async select(key, action) {
      calls.push(['select', key, action])
      box.after_select = true
      return true
    },
    async activate(key, x, y) {
      calls.push(['activate', key, x, y])
      return true
    },
    async secondary(key, x, y) {
      calls.push(['secondary', key, x, y])
      return true
    },
    async context(key, x, y) {
      calls.push(['context', key, x, y])
      return true
    },
    async scroll(key, delta, orientation) {
      calls.push(['scroll', key, delta, orientation])
      return true
    },
  }
  return watcher
}

const fake_notifications = () => {
  const box = {
    summary: { count: 2, unread: 1, seq: 7, latest: { id: 3 } },
    centre_open: false,
    pumps: 0,
    stops: 0,
    toggles: 0,
  }
  return {
    box,
    summary: () => box.summary,
    async pump() {
      box.pumps += 1
      return 1
    },
    async toggle_centre() {
      box.toggles += 1
      box.centre_open = !box.centre_open
      return true
    },
    async stop() {
      box.stops += 1
      return true
    },
  }
}

test('the embedded backend exposes the immutable TrayBackend state snapshot', async () => {
  const watcher = fake_watcher()
  const notifications = fake_notifications()
  const backend = create_tray_backend({ mode: 'embedded', watcher, notifications })
  assert.equal(backend.mode, 'embedded')
  assert.equal(backend.status, 'embedded')
  const first = backend.state()
  assert.equal(first.generation, 1)
  assert.equal(first.seq, 1)
  assert.equal(first.items.length, 1)
  const record = first.items[0]
  assert.equal(record.key, 'org.example.Item:/StatusNotifierItem')
  assert.equal(record.id, 'item')
  assert.equal(record.tone, 'warn')
  assert.equal(record.itemIsMenu, true)
  assert.equal(record.menuAvailable, true)
  assert.deepEqual(record.tooltip, { title: 'Item', description: 'Tip', icon: null })
  assert.equal(record.icon.kind, 'rgba')
  assert.equal(record.icon.width, 1)
  assert.equal(record.icon.hash, icon_hash(watcher.box.items[0].icon))
  assert.deepEqual(first.notify, { count: 2, unread: 1, seq: 7, latest: { id: 3 }, centreOpen: false })
  const same = backend.state()
  assert.equal(same.seq, 1, 'an unchanged state does not bump the sequence')
  watcher.box.items = [{ ...watcher.box.items[0], title: 'Changed', icon: null, glyph: '󰐃' }]
  const changed = backend.state()
  assert.equal(changed.seq, 2)
  assert.equal(changed.items[0].icon.kind, 'glyph')
  assert.equal(changed.items[0].icon.glyph, '󰐃')
  assert.ok(Object.isFrozen(changed))
  assert.ok(Object.isFrozen(changed.items))
})

test('commands route icon input, menus, scroll and notify clicks', async () => {
  const watcher = fake_watcher()
  const notifications = fake_notifications()
  const backend = create_embedded_backend({ watcher, notifications })
  const key = 'org.example.Item:/StatusNotifierItem'
  assert.equal(await backend.command({ type: 'icon_activate', key, rootX: 10, rootY: 20 }), true)
  assert.equal(await backend.command({ type: 'icon_secondary', key, rootX: 11, rootY: 21 }), true)
  assert.equal(await backend.command({ type: 'icon_context', key, rootX: 12, rootY: 22 }), true)
  assert.equal(await backend.command({ type: 'icon_scroll', key, delta: -1, orientation: 'vertical' }), true)
  assert.deepEqual(watcher.calls.slice(0, 4), [
    ['activate', key, 10, 20],
    ['secondary', key, 11, 21],
    ['context', key, 12, 22],
    ['scroll', key, -1, 'vertical'],
  ])
  const opened = await backend.command({ type: 'menu_open', key })
  assert.equal(opened.title, 'M1')
  assert.equal(backend.menus().title, 'M1')
  assert.equal(backend.menu_key(), key)
  assert.equal(await backend.command({ type: 'menu_action', key, action: 'menu:1' }), true)
  assert.equal(backend.menus().title, 'M2')
  assert.equal(await backend.command({ type: 'menu_close', key }), true)
  assert.equal(backend.menus(), null)
  assert.equal(await backend.command({ type: 'notify_click' }), true)
  assert.equal(notifications.box.toggles, 1)
  assert.ok((await backend.command({ type: 'bogus' })) instanceof Error)
})

test('poll drains watcher and notifications and reports failures as values', async () => {
  const watcher = fake_watcher()
  const notifications = fake_notifications()
  const backend = create_embedded_backend({ watcher, notifications, now: () => 42 })
  assert.equal(await backend.poll(), true)
  assert.equal(notifications.box.pumps, 1)
  assert.equal(watcher.calls.some((entry) => entry[0] === 'pump'), true)
  watcher.box.pump_error = new Error('bus gone')
  const failed = await backend.poll()
  assert.ok(failed instanceof Error)
})

test('set_context merges geometry and close stops sources once', async () => {
  const watcher = fake_watcher()
  const notifications = fake_notifications()
  const backend = create_embedded_backend({ watcher, notifications, theme: { text: '#fff' } })
  assert.equal(backend.set_context({ scaleMilli: 2000, dockRect: { x: 0, width: 48 } }), true)
  assert.equal(backend.context().scaleMilli, 2000)
  assert.deepEqual(backend.context().dockRect, { x: 0, width: 48 })
  assert.deepEqual(backend.context().theme, { text: '#fff' })
  assert.equal(await backend.close(), true)
  assert.equal(await backend.close(), true)
  assert.equal(watcher.box.stopped, 1)
  assert.equal(notifications.box.stops, 1)
  assert.equal(backend.status, 'disconnected')
})

test('service mode without a client degrades to a disconnected backend', async () => {
  const backend = create_tray_backend({ mode: 'service' })
  assert.equal(backend.mode, 'service')
  assert.equal(backend.status, 'disconnected')
  assert.equal(backend.state().items.length, 0)
  assert.equal(backend.menus(), null)
  assert.equal(await backend.poll(), false)
  assert.ok((await backend.command({ type: 'menu_open', key: 'x' })) instanceof Error)
  assert.equal(backend.set_context({}), false)
})
