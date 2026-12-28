// tray-workers — the isolated sni and notify services: control sockets over
// ctx.listen/standalone, state pushes, commands, icons, capabilities and
// multi-output notification placement, all with fake buses and fake popups.

import { assert, test } from 'test:runner'
import { stat } from 'rt:io'
import { run_notify, start_notify } from '../src/subsystems/notify/index.js'
import { create_ipc_client } from '../src/tray/ipc/socket.js'
import { cleanup, collect, fake_notify_bus, fake_popup, temp_root, wait_for } from './tray-workers-helpers.js'

test('the notify worker pushes state, renders icons and anchors to the bar output', async () => {
  const root = await temp_root()
  const bus = fake_notify_bus()
  const popup = fake_popup()
  const notices = { ready: 0, status: [] }
  const handle = await start_notify({
    runtime: root,
    ready: () => {
      notices.ready += 1
    },
    status: (value) => notices.status.push(value),
    log: () => {},
  }, {
    bus,
    runtime: root,
    open_popup: () => popup,
    now: () => 1000,
    icons: async (
      name,
    ) => (name === 'mail-icon' ? { width: 1, height: 1, rgba: Uint8Array.from([9, 8, 7, 255]) } : null),
    display: { width: 1000, height: 800 },
    milli: 1000,
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(notices.ready, 1)
  assert.ok(notices.status[0].startsWith('notify ready'))
  assert.deepEqual(bus.calls.request_name, ['org.freedesktop.Notifications'])
  const path = `${root}/notify/control`
  assert.equal((await stat(path)).mode & 0o777, 0o600)

  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  const initial = await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'notify_state'))
  assert.ok(initial.some((frame) => frame.message?.type === 'welcome' && frame.message.service === 'notify'))
  assert.equal(initial.find((frame) => frame.message?.type === 'notify_state').message.summary.count, 0)

  const hello = await client.request({
    type: 'hello',
    output: { x: 1920, y: 0, width: 1680, height: 1050 },
    scaleMilli: 1000,
    iconSize: 22,
  })
  assert.equal(hello.ok, true)
  const serial = bus.notify({ app_name: 'Mail', app_icon: 'mail-icon', summary: 'New mail' })
  assert.equal(await wait_for(() => bus.reply(serial) !== null), true)
  assert.equal(bus.reply(serial).signature, 'u')
  await handle.tick()
  const pushed = await collect(
    client,
    (frames) => frames.some((frame) => frame.message?.type === 'notify_state' && frame.message.summary.count === 1),
  )
  const state =
    pushed.find((frame) => frame.message?.type === 'notify_state' && frame.message.summary.count === 1).message
  assert.equal(state.summary.unread, 1)
  assert.equal(state.summary.latest.summary, 'New mail')
  assert.equal(state.centreOpen, false)
  assert.equal(popup.opens.length, 1)
  assert.equal(popup.opens[0].x, 1920 + 1680 - 320 - 12)
  assert.equal(popup.opens[0].y, 12)
  assert.ok(popup.opens[0].document.includes('<img class="app-ico"'))
  assert.ok(popup.opens[0].document.includes('data:image/png;base64,'))

  const clicked = await client.request({ type: 'notify_click', rootX: 10, rootY: 5 })
  assert.equal(clicked.ok, true)
  assert.equal(clicked.result, true)
  await handle.tick()
  const centre = await collect(
    client,
    (frames) => frames.some((frame) => frame.message?.type === 'notify_state' && frame.message.centreOpen === true),
  )
  assert.ok(centre.some((frame) => frame.message?.type === 'notify_state' && frame.message.centreOpen === true))
  assert.ok(popup.current.document.includes('<main>'))
  assert.ok(popup.current.document.includes('New mail'))

  const summary = await client.request({ type: 'summary' })
  assert.equal(summary.ok, true)
  assert.ok(summary.capabilities.includes('icon-static'))
  assert.equal(summary.capabilities.includes('body'), true)

  const moved = await client.request({
    type: 'hello',
    output: { x: 0, y: 0, width: 1280, height: 720 },
    scaleMilli: 1000,
  })
  assert.equal(moved.ok, true)
  await client.close()
  await handle.close()
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})

test('notify capabilities stay truthful without a popup or icons and actions round-trip', async () => {
  const root = await temp_root()
  const bus = fake_notify_bus()
  const handle = await start_notify({
    runtime: root,
    log: () => {},
  }, {
    bus,
    runtime: root,
    open_popup: null,
    icons: false,
    now: () => 1000,
    display: { width: 800, height: 600 },
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  const path = `${root}/notify/control`
  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  await collect(client, (frames) => frames.some((frame) => frame.message?.type === 'notify_state'))
  const summary = await client.request({ type: 'summary' })
  assert.equal(summary.ok, true)
  assert.equal(summary.capabilities.includes('icon-static'), false)
  assert.equal(summary.capabilities.includes('actions'), true)
  const serial = bus.notify({ summary: 'Quiet', expire_timeout: -1 })
  assert.equal(await wait_for(() => bus.reply(serial) !== null), true)
  await handle.tick()
  const action = await client.request({ type: 'centre_action', action: 'notify:dismiss-all' })
  assert.equal(action.ok, true)
  await handle.tick()
  const summary_after = await client.request({ type: 'summary' })
  assert.equal(summary_after.summary.count, 0)
  await client.close()
  await handle.close()
  await cleanup()
})

test('the notify worker runs until abort and cleans its socket', async () => {
  const root = await temp_root()
  const controller = new AbortController()
  const bus = fake_notify_bus()
  let ready = 0
  const running = run_notify({
    runtime: root,
    signal: controller.signal,
    ready: () => {
      ready += 1
    },
    log: () => {},
  }, { bus, runtime: root, open_popup: () => fake_popup(), now: () => 1000 })
  assert.equal(await wait_for(() => ready === 1), true)
  assert.equal((await stat(`${root}/notify/control`)).mode & 0o777, 0o600)
  controller.abort()
  assert.equal(await running, 0)
  const gone = await stat(`${root}/notify/control`).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup()
})
