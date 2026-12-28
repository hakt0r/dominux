// tray-matrix — real-app verification manifest plus automated fixture checks:
// icon target scaling at 1x/1.5x/2x, dynamic dbusmenu apps, XEmbed quirks and
// multi-output/bar-restart service workers.

import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import {
  checklist_lines,
  matrix_rows,
  required_matrix_ids,
  VERIFICATION_MATRIX,
  VERIFY_SCALES,
} from '../src/tray/verification-matrix.js'
import { decode_pixmap, nearest_pixmap, scale_down, target_metrics } from '../src/icon/scale.js'
import { status_metrics } from '../src/tray/metrics.js'
import { create_menu_client, MENU_IFACE } from '../src/tray/sni/menu.js'
import {
  apply_event,
  create_dock_model,
  EVENT,
  FOCUS,
  grab_key,
  parse_xembed_info,
  request_focus,
  SELECTION_CLEAR,
  XEMBED,
} from '../src/tray/xembed.js'
import { client_message, parse_event } from 'rt:x11/wire.js'
import { item, menu, section } from '../src/tray/provider.js'
import { create_service_backend } from '../src/tray/service-client.js'
import { start_sni } from '../src/subsystems/sni/index.js'
import { start_notify } from '../src/subsystems/notify/index.js'

const noop = () => {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let serial = 0
const temp_root = async () => {
  const root = `/tmp/dominux-tray-matrix-${Date.now()}-${serial++}`
  await mkdir(root)
  return root
}

const wait_for = async (fn, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await Promise.resolve().then(fn).catch(() => false)) return true
    await sleep(2)
  }
  return false
}

test('the verification manifest covers every required app class and scale', () => {
  const rows = matrix_rows()
  const ids = rows.map((row) => row.id)
  assert.equal(new Set(ids).size, ids.length, 'row ids are unique')
  for (const id of required_matrix_ids()) assert.ok(ids.includes(id), `missing ${id}`)
  for (const app of ['appindicator', 'qt', 'electron']) {
    for (const scale of VERIFY_SCALES) {
      const row = rows.find((entry) => entry.id === `${app}-${scale.id}`)
      assert.ok(row !== undefined, `${app} at ${scale.id}`)
      assert.equal(row.scaleMilli, scale.scaleMilli)
      assert.equal(row.transport, 'sni')
    }
  }
  const fixed = [
    'nextcloud',
    'dropbox',
    'steam',
    'gtk-status-icon',
    'wine',
    'java-swing',
    'multi-output',
    'bar-restart',
  ]
  for (const id of fixed) {
    assert.ok(rows.some((entry) => entry.id === id), id)
  }
  for (const row of rows) {
    assert.ok(row.checks.length > 0, `${row.id} checks`)
    assert.ok(row.fixture.includes('tray-matrix'), `${row.id} fixture`)
  }
  assert.equal(checklist_lines().length, VERIFICATION_MATRIX.length)
  assert.ok(checklist_lines().every((line) => line.startsWith('- [ ] ')))
})

test('icon fixtures scale appindicator/Qt/Electron pixmaps at 1x, 1.5x and 2x', () => {
  const source = (width, height, pixel) => {
    const rgba = new Uint8Array(width * height * 4)
    for (let at = 0; at < rgba.length; at += 4) rgba.set(pixel, at)
    return { width, height, rgba }
  }
  const argb = Uint8Array.from([255, 200, 100, 50, 128, 10, 20, 30])
  const decoded = decode_pixmap([2, 1, argb])
  assert.deepEqual([...decoded.rgba], [200, 100, 50, 255, 10, 20, 30, 128], 'network ARGB becomes RGBA')
  const candidates = [
    [16, 16, new Uint8Array(16 * 16 * 4).fill(255)],
    [24, 24, new Uint8Array(24 * 24 * 4).fill(192)],
    [32, 32, new Uint8Array(32 * 32 * 4).fill(128)],
    [64, 64, new Uint8Array(64 * 64 * 4).fill(64)],
  ]
  const expected = { 1000: 16, 1500: 24, 2000: 32 }
  for (const scale of VERIFY_SCALES) {
    const target = target_metrics({ height: 24, milli: scale.scaleMilli })
    assert.equal(target.size, expected[scale.scaleMilli], `target at ${scale.id}`)
    assert.equal(status_metrics({ height: 24, scaleMilli: scale.scaleMilli }).icon_size, target.size)
    const scaled = scale_down(source(64, 64, [200, 100, 50, 255]), target.size)
    assert.equal(scaled.width, expected[scale.scaleMilli])
    assert.equal(scaled.height, expected[scale.scaleMilli])
    assert.deepEqual([...scaled.rgba.subarray(0, 4)], [200, 100, 50, 255])
    const picked = nearest_pixmap(candidates, target.size)
    assert.equal(picked.width, expected[scale.scaleMilli], 'nearest pixmap matches the target')
    const small = scale_down(source(10, 10, [1, 2, 3, 255]), 32)
    assert.equal(small.width, 10, 'scale_down never upscales')
  }
})

const variant = (value) => ({ signature: 'v', value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const node = (id, entries, children = []) => [
  id,
  props_of(entries),
  children.map((child) => ({ signature: '(ia{sv}av)', value: child })),
]
const toggle_layout = (state) =>
  node(0, { 'children-display': 'submenu' }, [
    node(1, { label: 'Sync', 'toggle-type': 'checkmark', 'toggle-state': state }),
    node(2, { label: 'Account', 'children-display': 'submenu' }, [node(3, { label: 'Settings' })]),
  ])

const fake_menu_bus = (state) => {
  const calls = []
  const handlers = []
  return {
    calls,
    async call(request) {
      calls.push(request)
      if (request.member === 'AboutToShow') return [true]
      if (request.member === 'GetLayout') return [state.revision, state.layout]
      if (request.member === 'Event') {
        if (typeof state.on_event === 'function') state.on_event(request.body)
        return []
      }
      return new Error(`fixture: no reply for ${request.member}`)
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async deliver(message) {
      const full = { type: 'signal', ...message }
      for (const entry of [...handlers]) {
        const rule = entry.rule
        if (rule.interface !== undefined && rule.interface !== full.interface) continue
        if (rule.member !== undefined && rule.member !== full.member) continue
        if (rule.path !== undefined && rule.path !== full.path) continue
        await entry.handler(full)
      }
    },
  }
}

test('dynamic-menu fixtures cover Nextcloud toggles, Dropbox layout updates and Steam property updates', async () => {
  const nextcloud_state = {
    revision: 1,
    layout: toggle_layout(0),
    on_event: (body) => {
      if (body[0] !== 1) return
      nextcloud_state.revision = 2
      nextcloud_state.layout = toggle_layout(1)
    },
  }
  const nextcloud_bus = fake_menu_bus(nextcloud_state)
  const nextcloud = create_menu_client({ bus: nextcloud_bus, service: 'org.nextcloud', path: '/MenuBar' })
  const before = await nextcloud.model({ title: 'Nextcloud' })
  assert.equal(before.sections[0].items[0].checked, false)
  assert.equal(await nextcloud.click(1), true)
  const after = await nextcloud.model({ title: 'Nextcloud' })
  assert.equal(after.sections[0].items[0].checked, true)
  assert.equal(await nextcloud.open(2), true)
  const shown = nextcloud_bus.calls.filter((call) => call.member === 'AboutToShow').map((call) => call.body)
  assert.deepEqual(shown, [[0], [2]])
  nextcloud.stop()

  const dropbox_layout = (label) =>
    node(0, { 'children-display': 'submenu' }, [
      node(1, { label }),
      node(2, { label: 'More', 'children-display': 'submenu' }, [node(3, { label: 'Sync' })]),
    ])
  const dropbox_state = { revision: 1, layout: dropbox_layout('Sync') }
  const dropbox_bus = fake_menu_bus(dropbox_state)
  const dropbox = create_menu_client({ bus: dropbox_bus, service: 'org.dropbox', path: '/MenuBar' })
  await dropbox.model({ title: 'Dropbox' })
  dropbox_state.revision = 2
  dropbox_state.layout = dropbox_layout('Updated')
  await dropbox_bus.deliver({
    sender: 'org.dropbox',
    path: '/MenuBar',
    interface: MENU_IFACE,
    member: 'LayoutUpdated',
    body: [2, 0],
  })
  assert.equal(dropbox.dirty(), true)
  const updated = await dropbox.model({ title: 'Dropbox' })
  assert.equal(updated.sections[0].items[0].label, 'Updated')
  await dropbox.open(2)
  await dropbox.close_node(2)
  const events = dropbox_bus.calls.filter((call) => call.member === 'Event').map((call) => call.body[1])
  assert.deepEqual(events, ['opened', 'closed'])
  await dropbox_bus.deliver({
    sender: 'org.dropbox',
    path: '/MenuBar',
    interface: MENU_IFACE,
    member: 'LayoutUpdated',
    body: [1, 0],
  })
  assert.equal(dropbox.revision(), 2, 'stale revisions are ignored')
  dropbox.stop()

  const steam_state = {
    revision: 1,
    layout: node(0, {}, [node(1, { label: 'Sign in', 'icon-name': 'steam' })]),
  }
  const steam_bus = fake_menu_bus(steam_state)
  const steam = create_menu_client({ bus: steam_bus, service: 'org.steam', path: '/MenuBar' })
  await steam.model({ title: 'Steam' })
  await steam_bus.deliver({
    sender: 'org.steam',
    path: '/MenuBar',
    interface: MENU_IFACE,
    member: 'ItemsPropertiesUpdated',
    body: [
      [[1, props_of({ label: 'Online', 'toggle-type': 'checkmark', 'toggle-state': 1 })]],
      [[1, ['icon-name']]],
    ],
  })
  const patched = await steam.model({ title: 'Steam' })
  assert.equal(patched.sections[0].items[0].label, 'Online')
  assert.equal(patched.sections[0].items[0].kind, 'toggle')
  assert.equal(patched.sections[0].items[0].checked, true)
  assert.equal(patched.sections[0].items[0].icon, '')
  steam.stop()
})

test('xembed fixtures cover GtkStatusIcon, Wine reparent quirks and Java/Swing focus', () => {
  const model = create_dock_model({ width: 96, height: 24, self: 0x55 })
  assert.deepEqual(model.dock(0x201), { x: 0, width: 24 })
  assert.deepEqual(model.icon_info(0x201), { version: 0, flags: 1, mapped: true, present: false })
  assert.deepEqual(model.set_active(true).windows, [0x201])

  assert.deepEqual(model.dock(0x202), { x: 24, width: 24 })
  assert.equal(model.expect_unmap(0x202), true)
  const wine_unmap = parse_event((() => {
    const packet = new Uint8Array(32)
    packet[0] = 18
    new DataView(packet.buffer).setUint32(8, 0x202, true)
    return packet
  })())
  assert.equal(apply_event(model, wine_unmap, {}), null, 'reparent-induced unmap keeps the icon')
  assert.equal(model.has(0x202), true)
  const reparented = apply_event(model, { type: EVENT.REPARENT_NOTIFY, window: 0x202, parent: 0x999 }, {})
  assert.deepEqual(reparented, { type: 'remove', window: 0x202 })

  model.set_icon_info(0x201, { values: [1, 1] })
  assert.deepEqual(parse_xembed_info([1, 1]), { version: 1, flags: 1, mapped: true, present: true })
  const atoms = { _XEMBED: 0x2222 }
  const xembed_event = (data) => parse_event(client_message({ window: 0x55, type: atoms._XEMBED, format: 32, data }))
  const focus = apply_event(model, xembed_event(request_focus({ timestamp: 5 })), atoms)
  assert.equal(focus.type, 'request_focus')
  assert.equal(focus.window, 0x201)
  assert.equal(model.focused(), 0x201)
  const grab = apply_event(model, xembed_event(grab_key({ timestamp: 6, keycode: 38 })), atoms)
  assert.equal(grab.type, 'grab_key')
  assert.deepEqual(model.grabbed_keys(0x201), [38])
  assert.equal(XEMBED.REQUEST_FOCUS, 3)
  assert.equal(FOCUS.CURRENT, 0)
  const cleared = apply_event(model, { type: SELECTION_CLEAR, window: 0x55 }, atoms)
  assert.deepEqual(cleared, { type: 'selection_clear', windows: [0x201] })
  assert.equal(model.selection_owned(), false)
  assert.equal(model.dock(0x203), null)
})

test('service workers serve two outputs and survive a bar restart with their state intact', async () => {
  const root = await temp_root()
  const sni_path = `${root}/sni/control`
  const notify_path = `${root}/notify/control`
  const record = {
    key: 'org.fixture.Item:/StatusNotifierItem',
    id: 'fixture',
    title: 'Fixture',
    status: 'Active',
    icon: { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) },
    glyph: '',
    item_is_menu: false,
    menu_available: true,
    tooltip: { title: 'Fixture', description: 'Tip', icon: null },
    category: 'ApplicationStatus',
  }
  const watcher = {
    started: true,
    items: () => [record],
    menu_for: async () =>
      menu({
        title: 'Fixture',
        sections: [section('', [item({ action: 'menu:1', label: 'One' })])],
      }),
    select: async () => true,
    menu_about_to_show: async () => true,
    menu_dirty: () => false,
  }
  const notifications = {
    centre_open: false,
    summary: () => ({
      count: 1,
      unread: 1,
      seq: 2,
      latest: { id: 1, app: 'Mail', summary: 'Hi', body: 'Body', tone: 'warn' },
    }),
    capabilities: () => ['body', 'actions'],
    pump: async () => 0,
    set_display: () => {},
    toggle_centre: async () => true,
    stop: async () => true,
  }
  const sni = await start_sni({ runtime: root, log: noop }, { runtime: root, watcher, icon_resolver: null })
  const notify = await start_notify({ runtime: root, log: noop }, { runtime: root, service: notifications })
  assert.ok(!(sni instanceof Error), sni?.message)
  assert.ok(!(notify instanceof Error), notify?.message)
  try {
    const left = create_service_backend({ sni_path, notify_path, output: { x: 0, y: 0, width: 1920, height: 1080 } })
    const right = create_service_backend({
      sni_path,
      notify_path,
      output: { x: 1920, y: 0, width: 1920, height: 1080 },
    })
    const synced = () =>
      wait_for(async () => {
        await left.poll()
        await right.poll()
        const left_state = left.state()
        const right_state = right.state()
        return left_state.items.length === 1 && right_state.items.length === 1 &&
          left_state.notify.count === 1 && right_state.notify.count === 1
      })
    assert.equal(await synced(), true)
    assert.equal(left.state().items[0].title, 'Fixture')
    assert.equal(right.state().items[0].title, 'Fixture')
    assert.equal(left.state().notify.latest.summary, 'Hi')
    assert.equal(right.state().notify.latest.summary, 'Hi')
    const model = await left.command({ type: 'menu_open', key: record.key })
    assert.equal(model.title, 'Fixture')
    assert.equal(right.menus(), null)
    assert.equal(sni.status().connected, true)
    assert.equal(notify.status().connected, true)
    await left.close()
    await right.close()
    assert.equal(await wait_for(() => sni.status().clients === 0 && notify.status().clients === 0), true)

    const restarted = create_service_backend({
      sni_path,
      notify_path,
      output: { x: 0, y: 0, width: 1920, height: 1080 },
    })
    assert.equal(
      await wait_for(async () => {
        await restarted.poll()
        return restarted.state().items.length === 1 && restarted.state().notify.count === 1
      }),
      true,
    )
    assert.equal(restarted.state().items[0].title, 'Fixture')
    assert.equal(restarted.state().notify.latest.summary, 'Hi')
    await restarted.close()
  } finally {
    await sni.close()
    await notify.close()
    await remove(root, { recursive: true })
  }
})
