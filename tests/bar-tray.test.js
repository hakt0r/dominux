// bar-tray — the bar's service-mode state: bell synthesis from notify_state,
// materialized SNI icons from hashes, tray mode selection and dock roles.

import { assert, test } from 'test:runner'
import { notify_of } from '../src/bar/model.js'
import { backend_icons_of, create_backend_watcher, tray_mode_of } from '../src/bar/tray.js'
import { resolve_roles } from '../src/bar/roles.js'
import { icon_hash } from '../src/tray/records.js'

test('a service notify summary synthesizes the bell tone, badge and pulse', () => {
  const idle = notify_of([], { count: 0, unread: 0, seq: 0, latest: null })
  assert.equal(idle.tone, 'text')
  assert.equal(idle.badge, 0)
  assert.equal(idle.pulse, false)
  assert.equal(idle.count, 0)
  const unread = notify_of([], {
    count: 2,
    unread: 1,
    seq: 4,
    latest: { id: 3, app: 'Mail', summary: 'Hi', tone: 'text' },
  })
  assert.equal(unread.tone, 'warn')
  assert.equal(unread.count, 2)
  assert.equal(unread.unread, 1)
  assert.equal(unread.badge, 2)
  assert.equal(unread.pulse, true)
  assert.equal(unread.latest.summary, 'Hi')
  const urgent = notify_of([], {
    count: 1,
    unread: 1,
    seq: 5,
    latest: { id: 4, app: 'Mail', summary: 'Now', tone: 'bad' },
  })
  assert.equal(urgent.tone, 'bad')
  assert.equal(notify_of([], null), null)
})

test('service item descriptors materialize their icon, attention and overlay bytes', () => {
  const base = { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) }
  const attention = { width: 1, height: 1, rgba: Uint8Array.from([40, 50, 60, 255]) }
  const overlay = { width: 1, height: 1, rgba: Uint8Array.from([70, 80, 90, 255]) }
  const store = new Map([
    [icon_hash(base), base],
    [icon_hash(attention), attention],
    [icon_hash(overlay), overlay],
  ])
  const items = [{
    key: 'org.example.Item:/StatusNotifierItem',
    id: 'item',
    title: 'Item',
    tone: 'warn',
    glyph: '',
    icon: { kind: 'rgba', hash: icon_hash(base), width: 1, height: 1 },
    attention: { kind: 'rgba', hash: icon_hash(attention), width: 1, height: 1 },
    overlay: { kind: 'rgba', hash: icon_hash(overlay), width: 1, height: 1 },
    tooltip: { title: 'Tip', description: 'Body', icon: null },
  }, {
    key: 'missing',
    id: 'missing',
    title: 'Missing',
    tone: 'dim',
    icon: { kind: 'glyph', glyph: '󰐃' },
    tooltip: 'Plain',
  }]
  const icons = backend_icons_of(items, (hash) => store.get(hash) ?? null)
  assert.deepEqual(icons[0].icon.rgba, base.rgba)
  assert.deepEqual(icons[0].attention.rgba, attention.rgba)
  assert.deepEqual(icons[0].overlay.rgba, overlay.rgba)
  assert.equal(icons[0].tooltip, 'Tip · Body')
  assert.equal(icons[1].icon, null)
  assert.equal(icons[1].glyph, '󰐃')
  assert.equal(icons[1].tooltip, 'Plain')
  const missing_lookup = backend_icons_of([items[0]], () => null)
  assert.equal(missing_lookup[0].icon, null)
  assert.equal(missing_lookup[0].glyph, '󰐃')
})

test('the backend watcher adapter routes menus and clicks through commands', async () => {
  const calls = []
  const menu = { title: 'M', sections: [], width: 320 }
  const backend = {
    items: () => [],
    record: () => null,
    menus: () => null,
    menu_key: () => null,
    menu_dirty: () => false,
    menu_revisions: () => new Map(),
    poll: async () => true,
    command: async (message) => {
      calls.push(message)
      if (message.type === 'menu_open') return menu
      return true
    },
  }
  const watcher = create_backend_watcher(backend)
  assert.equal(await watcher.menu_for('key'), menu)
  assert.equal(await watcher.select('key', 'menu:1'), true)
  assert.equal(await watcher.menu_about_to_show('key', 4), true)
  assert.equal(await watcher.activate('key', 10, 20), true)
  assert.equal(await watcher.secondary('key', 11, 21), true)
  assert.equal(await watcher.context('key', 12, 22), true)
  assert.equal(await watcher.scroll('key', -1, 'horizontal'), true)
  assert.deepEqual(calls.map((entry) => entry.type), [
    'menu_open',
    'menu_action',
    'menu_about_to_show',
    'icon_activate',
    'icon_secondary',
    'icon_context',
    'icon_scroll',
  ])
  assert.equal(calls[3].rootX, 10)
  assert.equal(calls[6].orientation, 'horizontal')
})

test('the embedded flag config and service env pick the tray mode', () => {
  const env = (table) => (key) => table[key] ?? null
  assert.equal(tray_mode_of({ config: {}, env: env({}) }), 'embedded')
  assert.equal(tray_mode_of({ config: {}, env: env({ DOMINUX_TRAY_EMBEDDED: '1' }) }), 'embedded')
  assert.equal(tray_mode_of({ config: {}, env: env({ DOMINUX_TRAY_EMBEDDED: '0' }) }), 'service')
  assert.equal(tray_mode_of({ config: {}, env: env({ DOMINUX_NOTIFY_CONTROL: '/run/notify/control' }) }), 'service')
  assert.equal(tray_mode_of({ config: {}, env: env({ DOMINUX_RUNTIME_DIR: '/run/user/1000/dominux' }) }), 'embedded')
  assert.equal(tray_mode_of({ config: { tray_mode: 'embedded' }, env: env({ DOMINUX_SNI_CONTROL: '/x' }) }), 'embedded')
  assert.equal(tray_mode_of({ config: { tray_mode: 'service' }, env: env({}) }), 'service')
})

test('the dock role honours --no-dock and the secondary panel still consumes SNI and notify', () => {
  const config = { tray: true, sni: true, notifications: true, dock: false }
  assert.deepEqual(resolve_roles({ primary: true, config }), {
    dock: false,
    notifications: true,
    watcher: true,
    sni: true,
  })
  assert.deepEqual(resolve_roles({ primary: false, config: { tray: true, sni: true, notifications: true } }), {
    dock: false,
    notifications: false,
    watcher: false,
    sni: false,
  })
  assert.deepEqual(
    resolve_roles({ primary: false, roles: 'sni', config: { tray: true, sni: true, notifications: true } }),
    {
      dock: false,
      notifications: false,
      watcher: true,
      sni: true,
    },
  )
})
