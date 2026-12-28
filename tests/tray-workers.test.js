// tray-workers — the isolated sni and notify services: control sockets over
// ctx.listen/standalone, state pushes, commands, icons, capabilities and
// multi-output notification placement, all with fake buses and fake popups.

import { assert, test } from 'test:runner'
import { mkdir, stat } from 'rt:io'
import { run_sni, start_sni } from '../src/subsystems/sni/index.js'
import { create_ipc_client } from '../src/tray/ipc/socket.js'
import { load_backend } from '../src/backend/mesh.js'
import { icon_hash } from '../src/tray/records.js'
import { cleanup, collect, fake_sni_bus, item_props, sni_replies, temp_root, wait_for } from './tray-workers-helpers.js'

test('the sni worker owns both watcher names, serves control state, icons and commands', async () => {
  const root = await temp_root()
  const bus = fake_sni_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', item_props()]]),
    replies: sni_replies(),
  })
  const notices = { ready: 0, status: [] }
  const handle = await start_sni({
    runtime: root,
    ready: () => {
      notices.ready += 1
    },
    status: (value) => notices.status.push(value),
    log: () => {},
  }, { bus, runtime: root, icon_target: 16, milli: 1000 })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(notices.ready, 1)
  assert.ok(notices.status[0].startsWith('sni ready'))
  assert.equal(handle.status().connected, true)
  assert.deepEqual(bus.names, ['org.freedesktop.StatusNotifierWatcher', 'org.kde.StatusNotifierWatcher'])
  const path = `${root}/sni/control`
  assert.equal((await stat(path)).mode & 0o777, 0o600)

  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  const initial = await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'state'))
  assert.ok(initial.some((frame) => frame.message?.type === 'welcome' && frame.message.service === 'sni'))
  assert.deepEqual(initial.find((frame) => frame.message?.type === 'state').message.items, [])

  await bus.deliver({
    type: 'method_call',
    sender: ':1.7',
    path: '/StatusNotifierWatcher',
    interface: 'org.kde.StatusNotifierWatcher',
    member: 'RegisterStatusNotifierItem',
    body: ['org.example.Item'],
    serial: 60,
  })
  await handle.tick()
  const updated = await collect(
    client,
    (frames) =>
      frames.some((frame) => frame.kind === 'binary' && frame.header.type === 'icon') &&
      frames.some((frame) => frame.message?.type === 'state' && frame.message.items.length === 1),
  )
  const binary = updated.find((frame) => frame.kind === 'binary' && frame.header.type === 'icon')
  const icon = { width: 1, height: 1, rgba: Uint8Array.from([10, 20, 30, 255]) }
  assert.equal(binary.header.hash, icon_hash(icon))
  assert.equal(binary.header.width, 1)
  assert.deepEqual([...binary.payload], [10, 20, 30, 255])
  const state = updated.find((frame) => frame.message?.type === 'state' && frame.message.items.length === 1).message
  assert.equal(state.items[0].key, 'org.example.Item:/StatusNotifierItem')
  assert.equal(state.items[0].icon.hash, icon_hash(icon))

  const activated = await client.request({ type: 'icon_activate', key: state.items[0].key, rootX: 100, rootY: 20 })
  assert.equal(activated.ok, true)
  const call = bus.calls.find((request) => request.member === 'Activate')
  assert.deepEqual(call.body, [100, 20])
  assert.equal(
    await client.request({ type: 'icon_scroll', key: state.items[0].key, delta: -1, orientation: 'vertical' }).then((
      r,
    ) => r.ok),
    true,
  )
  const menu = await client.request({ type: 'menu_open', key: state.items[0].key })
  assert.equal(menu.ok, true)
  assert.equal(menu.model.sections[0].items[0].label, 'One')
  const summary = await client.request({ type: 'summary' })
  assert.equal(summary.items.length, 1)
  assert.equal((await client.request({ type: 'bogus' })) instanceof Error, true)

  await client.close()
  await handle.close()
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})

test('the sni worker survives an absent bus and uses an inherited control fd', async () => {
  const root = await temp_root()
  const path = `${root}/sni/control`
  const ops = await load_backend()
  await mkdir(`${root}/sni`)
  const bound = await ops.listen_unix({ path, mode: 0o600, backlog: 4 })
  assert.ok(!(bound instanceof Error), bound?.message)
  let ready = 0
  const handle = await start_sni({
    runtime: root,
    ready: () => {
      ready += 1
    },
    listen: (name) => (name === 'control' ? bound.fd : null),
    log: () => {},
  }, {
    runtime: root,
    connect_bus: async () => new Error('no bus'),
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(ready, 1)
  assert.equal(handle.status().connected, false)
  assert.equal(handle.server.standalone, false)
  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  const frames = await collect(client, (entries) => entries.some((frame) => frame.message?.type === 'state'))
  assert.deepEqual(frames.find((frame) => frame.message?.type === 'state').message.items, [])
  await client.close()
  await handle.close()
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  await cleanup()
})

test('the sni worker runs until abort, signals ready and cleans its socket', async () => {
  const root = await temp_root()
  const controller = new AbortController()
  const bus = fake_sni_bus()
  let ready = 0
  const running = run_sni({
    runtime: root,
    signal: controller.signal,
    ready: () => {
      ready += 1
    },
    log: () => {},
  }, { bus, runtime: root })
  assert.equal(await wait_for(() => ready === 1), true)
  assert.equal((await stat(`${root}/sni/control`)).mode & 0o777, 0o600)
  controller.abort()
  assert.equal(await running, 0)
  const gone = await stat(`${root}/sni/control`).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})
