import { test, assert } from 'test:runner'
import { create_embedded_backend, icon_hash } from '../src/tray/backend.js'
import { item, menu, section } from '../src/tray/provider.js'

const solid = (r, g, b) => ({ width: 1, height: 1, rgba: Uint8Array.from([r, g, b, 255]) })

const fake_watcher = () => {
  const calls = []
  const base = solid(10, 20, 30)
  const attention = solid(40, 50, 60)
  const overlay = solid(70, 80, 90)
  const tooltip_icon = solid(1, 1, 1)
  let version = 1
  const box = {
    about: [],
    items: [{
      key: 'org.example.Item:/StatusNotifierItem',
      id: 'item',
      title: 'Item',
      status: 'NeedsAttention',
      icon: base,
      glyph: '',
      attention,
      overlay,
      category: 'Communications',
      ordering_index: 5,
      window_id: 77,
      icon_theme_path: '/icons',
      x_ayatana_label: 'Label',
      item_is_menu: true,
      menu_available: true,
      tooltip: { title: 'Tip', description: 'Body', icon: tooltip_icon },
    }],
  }
  const watcher = {
    box,
    calls,
    items: () => box.items,
    record: (key) => box.items.find((entry) => entry.key === key) ?? null,
    async pump() {
      return 1
    },
    async menu_for() {
      calls.push(['menu_for'])
      return menu({
        title: `M${version}`,
        sections: [section('', [item({ action: 'menu:1', label: 'One' })])],
      })
    },
    async menu_about_to_show(key, node) {
      calls.push(['menu_about_to_show', key, node])
      box.about.push(node)
      version += 1
      return true
    },
    async select() {
      return true
    },
  }
  return watcher
}

test('the embedded backend exposes attention, overlay, tooltip icon and extra fields', () => {
  const watcher = fake_watcher()
  const backend = create_embedded_backend({ watcher })
  const record = backend.state().items[0]
  const source = watcher.box.items[0]
  assert.equal(record.icon.kind, 'rgba')
  assert.equal(record.icon.hash, icon_hash(source.icon))
  assert.equal(record.attention.kind, 'rgba')
  assert.equal(record.attention.hash, icon_hash(source.attention))
  assert.equal(record.overlay.kind, 'rgba')
  assert.equal(record.overlay.hash, icon_hash(source.overlay))
  assert.deepEqual(record.tooltip, {
    title: 'Tip',
    description: 'Body',
    icon: { kind: 'rgba', hash: icon_hash(source.tooltip.icon), width: 1, height: 1 },
  })
  assert.equal(record.category, 'Communications')
  assert.equal(record.orderingIndex, 5)
  assert.equal(record.windowId, 77)
  assert.equal(record.iconThemePath, '/icons')
  assert.equal(record.xAyatanaLabel, 'Label')
})

test('menu_about_to_show calls the watcher and refreshes the open model', async () => {
  const watcher = fake_watcher()
  const backend = create_embedded_backend({ watcher })
  const key = 'org.example.Item:/StatusNotifierItem'
  const opened = await backend.command({ type: 'menu_open', key })
  assert.equal(opened.title, 'M1')
  const done = await backend.command({ type: 'menu_about_to_show', key, nodeId: 4 })
  assert.equal(done, true)
  assert.deepEqual(watcher.calls.find((entry) => entry[0] === 'menu_about_to_show'), ['menu_about_to_show', key, 4])
  assert.equal(backend.menus().title, 'M2')
})
