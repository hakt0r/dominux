// tray-service — the bar's two-service TrayBackend: framed control sockets,
// binary icon hashes, reconnect/generation reset, multi-bar state and parity
// with the embedded backend.

import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { create_ipc_server, send_to_client } from '../src/tray/ipc/socket.js'
import { create_service_backend } from '../src/tray/service-client.js'
import { create_embedded_backend, create_tray_backend, icon_hash } from '../src/tray/backend.js'
import { item_record } from '../src/tray/records.js'
import { tray_mode_of } from '../src/bar/tray.js'

let counter = 0
const roots = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const temp_root = async () => {
  const root = `/tmp/dm-tray-svc-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const wait_for = async (fn, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await Promise.resolve().then(fn).catch(() => false)) return true
    await sleep(2)
  }
  return false
}

const source_item = (extra = {}) => ({
  key: 'org.example.Item:/StatusNotifierItem',
  id: 'item',
  title: 'Item',
  status: 'NeedsAttention',
  icon: { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) },
  glyph: '',
  item_is_menu: true,
  menu_available: true,
  tooltip: { title: 'Tip', description: 'Body', icon: null },
  ...extra,
})

const notify_summary = (extra = {}) => ({
  count: 2,
  unread: 1,
  seq: 7,
  latest: { id: 3, app: 'Mail', summary: 'Hi', body: 'Body', tone: 'warn' },
  ...extra,
})

const start_fake_notify = async ({ path, summary = notify_summary(), centreOpen = false, calls = [] }) => {
  const server = await create_ipc_server({
    path,
    on_client: (client) => {
      send_to_client(server.state, client, { v: 1, type: 'welcome', service: 'notify', generation: 1 })
      send_to_client(server.state, client, { v: 1, type: 'notify_state', seq: 1, summary, centreOpen })
    },
    on_message: (client, frame) => {
      if (frame.kind !== 'json') return null
      const message = frame.message
      calls.push(message)
      if (message.type === 'notify_click') return { v: 1, type: 'reply', seq: message.seq, ok: true, result: true }
      if (message.type === 'summary') return { v: 1, type: 'reply', seq: message.seq, ok: true, summary, centreOpen }
      return { v: 1, type: 'reply', seq: message.seq, ok: true }
    },
  })
  return { server }
}

const start_fake_sni = async ({ path, items = [source_item()], calls = [], menu_title = 'M1' }) => {
  const records = items.map((entry) => item_record(entry))
  const icons = new Map()
  for (const entry of items) {
    if (entry.icon) icons.set(icon_hash(entry.icon), entry.icon)
  }
  const server = await create_ipc_server({
    path,
    on_client: (client) => {
      send_to_client(server.state, client, { v: 1, type: 'welcome', service: 'sni', generation: 1 })
      for (const [hash, icon] of icons) {
        send_to_client(
          server.state,
          client,
          { v: 1, type: 'icon', hash, width: icon.width, height: icon.height },
          icon.rgba,
        )
      }
      send_to_client(server.state, client, { v: 1, type: 'state', seq: 1, generation: 1, items: records })
    },
    on_message: (client, frame) => {
      if (frame.kind !== 'json') return null
      const message = frame.message
      calls.push(message)
      if (message.type === 'menu_open') {
        const model = { title: menu_title, sections: [], width: 320 }
        send_to_client(server.state, client, { v: 1, type: 'menu', key: message.key, menuSeq: 1, revision: 1, model })
        return { v: 1, type: 'reply', seq: message.seq, ok: true, key: message.key, menuSeq: 1, revision: 1, model }
      }
      if (message.type === 'menu_action') {
        const model = { title: `${menu_title}+`, sections: [], width: 320 }
        send_to_client(server.state, client, { v: 1, type: 'menu', key: message.key, menuSeq: 2, revision: 2, model })
        return { v: 1, type: 'reply', seq: message.seq, ok: true, result: true, model }
      }
      if (message.type === 'menu_about_to_show') {
        return { v: 1, type: 'reply', seq: message.seq, ok: true, result: true }
      }
      if (message.type === 'summary') return { v: 1, type: 'reply', seq: message.seq, ok: true, items: records }
      return { v: 1, type: 'reply', seq: message.seq, ok: true, result: true }
    },
  })
  return { server, records, icons }
}

const pair_of = async (root, options = {}) => {
  const sni_path = `${root}/sni/control`
  const notify_path = `${root}/notify/control`
  const calls = { sni: [], notify: [] }
  const sni = await start_fake_sni({ path: sni_path, calls: calls.sni, ...(options.sni ?? {}) })
  const notify = await start_fake_notify({ path: notify_path, calls: calls.notify, ...(options.notify ?? {}) })
  return { sni, notify, calls, sni_path, notify_path }
}

const sync = async (backend) => {
  await wait_for(async () => {
    await backend.poll()
    const state = backend.state()
    return state.items.length > 0 && backend.notify_state().summary !== null
  })
  return backend.state()
}

test('the service backend contracts both services, icon hashes and commands', async () => {
  const root = await temp_root()
  let now = 0
  const { sni, notify, calls, sni_path, notify_path } = await pair_of(root)
  const backend = create_service_backend({
    sni_path,
    notify_path,
    now: () => now,
    retry_ms: 10,
    output: { x: 1920, y: 0, width: 1680, height: 1050 },
  })
  const state = await sync(backend)
  assert.equal(backend.mode, 'service')
  assert.equal(backend.status, 'service')
  const item = state.items[0]
  assert.equal(item.key, 'org.example.Item:/StatusNotifierItem')
  assert.equal(item.itemIsMenu, true)
  assert.equal(item.menuAvailable, true)
  const hash = icon_hash(source_item().icon)
  assert.deepEqual(item.icon, { kind: 'rgba', hash, width: 1, height: 1 })
  assert.deepEqual([...backend.icon(hash).rgba], [10, 20, 30, 255])
  assert.deepEqual(state.notify, {
    count: 2,
    unread: 1,
    seq: 7,
    latest: { id: 3, app: 'Mail', summary: 'Hi', body: 'Body', tone: 'warn' },
    centreOpen: false,
  })
  assert.equal(state.dock, null)

  assert.equal(await backend.command({ type: 'icon_activate', key: item.key, rootX: 10, rootY: 20 }), true)
  assert.equal(await backend.command({ type: 'icon_secondary', key: item.key, rootX: 11, rootY: 21 }), true)
  assert.equal(await backend.command({ type: 'icon_context', key: item.key, rootX: 12, rootY: 22 }), true)
  assert.equal(await backend.command({ type: 'icon_scroll', key: item.key, delta: -1, orientation: 'vertical' }), true)
  assert.deepEqual(calls.sni.filter((entry) => entry.type.startsWith('icon_')).map((entry) => entry.type), [
    'icon_activate',
    'icon_secondary',
    'icon_context',
    'icon_scroll',
  ])
  assert.equal(calls.sni.find((entry) => entry.type === 'icon_activate').rootX, 10)
  assert.equal(calls.sni.find((entry) => entry.type === 'icon_scroll').orientation, 'vertical')

  const model = await backend.command({ type: 'menu_open', key: item.key })
  assert.equal(model.title, 'M1')
  assert.equal(backend.menus().title, 'M1')
  assert.equal(backend.menu_key(), item.key)
  assert.equal(await backend.command({ type: 'menu_action', key: item.key, action: 'menu:1' }), true)
  assert.equal(backend.menus().title, 'M1+')
  assert.equal(await backend.command({ type: 'menu_about_to_show', key: item.key, nodeId: 4 }), true)
  assert.equal(await backend.command({ type: 'menu_close', key: item.key }), true)
  assert.equal(backend.menus(), null)

  assert.equal(await backend.command({ type: 'notify_click', rootX: 99, rootY: 5 }), true)
  const click = calls.notify.find((entry) => entry.type === 'notify_click')
  assert.equal(click.rootX, 99)
  assert.deepEqual(click.output, { x: 1920, y: 0, width: 1680, height: 1050 })
  assert.ok((await backend.command({ type: 'bogus' })) instanceof Error)
  assert.equal(backend.set_context({ scaleMilli: 2000 }), true)

  await backend.close()
  await backend.close()
  assert.equal(backend.status, 'disconnected')
  await sni.server.close()
  await notify.server.close()
  await cleanup()
})

test('every connected bar receives broadcasts while menus stay per connection', async () => {
  const root = await temp_root()
  const { sni, notify, sni_path, notify_path } = await pair_of(root)
  const left = create_service_backend({ sni_path, notify_path, output: { x: 0, y: 0, width: 1920, height: 1080 } })
  const right = create_service_backend({ sni_path, notify_path, output: { x: 1920, y: 0, width: 1920, height: 1080 } })
  await sync(left)
  await sync(right)
  assert.equal(sni.server.clients(), 2)
  assert.equal(notify.server.clients(), 2)
  const updated = [source_item({ title: 'Renamed' })]
  sni.server.broadcast({ v: 1, type: 'state', seq: 2, generation: 1, items: [item_record(updated[0])] })
  assert.equal(
    await wait_for(async () => {
      await left.poll()
      await right.poll()
      return left.state().items[0]?.title === 'Renamed' && right.state().items[0]?.title === 'Renamed'
    }),
    true,
  )
  const model_left = await left.command({ type: 'menu_open', key: updated[0].key })
  assert.equal(model_left.title, 'M1')
  assert.equal(left.menus().title, 'M1')
  assert.equal(right.menus(), null)
  await left.close()
  await right.close()
  await sni.server.close()
  await notify.server.close()
  await cleanup()
})

test('a reconnect bumps generation, clears stale state and fetches new icons', async () => {
  const root = await temp_root()
  let now = 0
  const sni_path = `${root}/sni/control`
  const notify_path = `${root}/notify/control`
  let sni = await start_fake_sni({ path: sni_path })
  let notify = await start_fake_notify({ path: notify_path })
  const backend = create_service_backend({ sni_path, notify_path, now: () => now, retry_ms: 10, max_retry_ms: 40 })
  const first = await sync(backend)
  const first_generation = first.generation
  const first_hash = first.items[0].icon.hash
  assert.ok(backend.icon(first_hash) !== null)

  await sni.server.close()
  await notify.server.close()
  assert.equal(
    await wait_for(async () => {
      await backend.poll()
      return backend.status === 'disconnected'
    }),
    true,
  )
  assert.equal(backend.state().items.length, 0)
  assert.equal(backend.state().notify.count, 0)
  assert.equal(backend.icon(first_hash), null)

  const changed = source_item({
    title: 'After restart',
    icon: { width: 1, height: 1, rgba: Uint8Array.from([1, 2, 3, 255]) },
  })
  const new_hash = icon_hash(changed.icon)
  sni = await start_fake_sni({ path: sni_path, items: [changed] })
  notify = await start_fake_notify({ path: notify_path, summary: notify_summary({ count: 5, unread: 4, seq: 9 }) })
  now = 100
  assert.equal(
    await wait_for(async () => {
      await backend.poll()
      const state = backend.state()
      return state.items.length === 1 && state.items[0].title === 'After restart' && state.notify.count === 5
    }),
    true,
  )
  const second = backend.state()
  assert.ok(second.generation > first_generation)
  assert.equal(second.items[0].icon.hash, new_hash)
  assert.deepEqual([...backend.icon(new_hash).rgba], [1, 2, 3, 255])
  assert.equal(backend.icon(first_hash), null)
  await backend.close()
  await sni.server.close()
  await notify.server.close()
  await cleanup()
})

test('the service backend degrades on a missing socket and retries with backoff', async () => {
  let attempts = 0
  let now = 0
  const backend = create_service_backend({
    sni_path: '/nonexistent/sni/control',
    notify_path: '/nonexistent/notify/control',
    connect: async () => {
      attempts += 1
      return new Error('ENOENT')
    },
    now: () => now,
    retry_ms: 100,
    max_retry_ms: 400,
  })
  assert.equal(backend.status, 'disconnected')
  assert.equal(await backend.poll(), false)
  assert.equal(attempts, 2)
  assert.equal(await backend.poll(), false)
  assert.equal(attempts, 2)
  now = 99
  assert.equal(await backend.poll(), false)
  assert.equal(attempts, 2)
  now = 100
  assert.equal(await backend.poll(), false)
  assert.equal(attempts, 4)
  assert.ok((await backend.command({ type: 'icon_activate', key: 'x' })) instanceof Error)
  assert.ok((await backend.command({ type: 'menu_open', key: 'x' })) instanceof Error)
  assert.equal(backend.set_context({}), false)
  await backend.close()
})

test('embedded and service snapshots carry the same item and notify shapes', async () => {
  const root = await temp_root()
  const record = source_item()
  const note = { summary: () => ({ count: 3, unread: 2, seq: 4, latest: null }), centre_open: true }
  const watcher = {
    items: () => [record],
    async pump() {
      return 1
    },
  }
  const embedded = create_embedded_backend({ watcher, notifications: note })
  const expected = embedded.state()
  const { sni, notify, sni_path, notify_path } = await pair_of(root, {
    sni: { items: [record] },
    notify: { summary: { count: 3, unread: 2, seq: 4, latest: null }, centreOpen: true },
  })
  const service = create_service_backend({ sni_path, notify_path })
  await wait_for(async () => {
    await service.poll()
    const state = service.state()
    return state.items.length > 0 && state.notify.count === 3
  })
  const actual = service.state()
  assert.deepEqual(actual.items, expected.items)
  assert.deepEqual(actual.notify, expected.notify)
  assert.equal(actual.generation, expected.generation)
  await embedded.close()
  await service.close()
  await sni.server.close()
  await notify.server.close()
  await cleanup()
})

test('the tray backend defaults to service mode while the embedded flag survives', () => {
  const service = create_tray_backend({ env: {} })
  assert.equal(service.mode, 'service')
  const embedded = create_tray_backend({ env: { DOMINUX_TRAY_EMBEDDED: '1' }, watcher: { items: () => [] } })
  assert.equal(embedded.mode, 'embedded')
  const explicit = create_tray_backend({ mode: 'embedded', watcher: { items: () => [] } })
  assert.equal(explicit.mode, 'embedded')
  assert.equal(tray_mode_of({ config: {}, env: { DOMINUX_TRAY_EMBEDDED: '1' } }), 'embedded')
  assert.equal(tray_mode_of({ config: {}, env: { DOMINUX_SNI_CONTROL: '/run/sni/control' } }), 'service')
  assert.equal(tray_mode_of({ config: { tray_mode: 'embedded' }, env: {} }), 'embedded')
  assert.equal(tray_mode_of({ config: { tray_mode: 'service' }, env: {} }), 'service')
})
