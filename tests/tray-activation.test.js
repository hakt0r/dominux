// tray-activation — opt-in D-Bus activation files for notify/sni, canonical
// systemd units, duplicate-start safety and socket/name readiness fixtures.

import { test, assert } from 'test:runner'
import { mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { render_definition } from '../tools/service/render.js'
import { render_activation, activation_files, install_units, uninstall_units } from '../tools/service/install.js'
import { parse_service_file } from '../src/dbusd/services.js'
import { create_ipc_client, create_ipc_server } from '../src/tray/ipc/socket.js'
import { create_watcher } from '../src/tray/sni/watcher.js'
import { start_sni } from '../src/subsystems/sni/index.js'
import { start_notify } from '../src/subsystems/notify/index.js'
import * as sock from '../src/backend/sock.js'

let serial = 0
const temp_root = async () => {
  const root = `/tmp/dominux-tray-act-${Date.now()}-${serial++}`
  await mkdir(root)
  return root
}
const exists = (path) => readFile(path, { encoding: 'utf8' }).then(() => true, () => false)
const noop = () => {}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const fake_runner = () => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    return { success: true, stdout: '', stderr: '' }
  }
  runner.calls = calls
  return runner
}

const fixture_sni_bus = (events, request = null) => {
  const handlers = []
  return {
    unique_name: ':1.41',
    connected: true,
    handlers,
    async call(message) {
      if (message.member === 'GetNameOwner') return []
      return new Error('fixture: no reply')
    },
    async get_all_properties() {
      return new Error('fixture: no properties')
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async request_name(name) {
      events.push(`name:${name}`)
      return request === null ? { code: 1 } : request(name)
    },
    async release_name(name) {
      events.push(`release:${name}`)
      return { code: 1 }
    },
    send() {},
    emit() {},
    async pump() {
      return 0
    },
  }
}

const fixture_notify_bus = (events) => ({
  unique_name: ':1.42',
  connected: true,
  async request_name(name) {
    events.push(`name:${name}`)
    return { code: 1 }
  },
  async release_name(name) {
    events.push(`release:${name}`)
    return { code: 1 }
  },
  on() {
    return noop
  },
  send() {},
  emit() {},
  async pump() {
    return 0
  },
})

await test('notify and sni activation files render, parse and point at their systemd units', () => {
  const rendered = ['notify', 'sni'].map((name) => render_activation(BY_NAME[name], { root: '/opt/dominux' }))
  for (const result of rendered) {
    assert.equal(result.ok, true, result.errors ? JSON.stringify(result.errors) : '')
    const parsed = parse_service_file(result.text, `/tmp/${result.filename}`)
    assert.equal(parsed.ok, true, parsed.error?.message)
    assert.equal(parsed.service.dominuxService, result.name)
    assert.equal(parsed.service.systemdService, `dominux-${result.name}.service`)
    assert.equal(parsed.service.argv[0], '/opt/dominux/current/bin/dominux')
    assert.deepEqual(parsed.service.argv.slice(1), ['service', 'exec', result.name])
  }
  assert.equal(rendered[0].filename, 'org.freedesktop.Notifications.service')
  assert.equal(rendered[1].filename, 'org.kde.StatusNotifierWatcher.service')
  const installed = activation_files([BY_NAME.dbus, BY_NAME.notify, BY_NAME.sni], { root: '/opt/dominux' })
  assert.deepEqual(Object.keys(installed).sort(), [
    'org.freedesktop.Notifications.service',
    'org.kde.StatusNotifierWatcher.service',
  ])
  assert.equal(render_activation(BY_NAME.dbus).ok, false)
  assert.equal(render_activation(BY_NAME.audio).ok, false)
})

await test('subsystem install --activation writes opt-in bus files and uninstall removes them', async () => {
  const root = await temp_root()
  const unit_dir = `${root}/user`
  const dbus_dir = `${root}/dbus`
  const runner = fake_runner()
  try {
    const code = await install_units({
      definitions: [BY_NAME.notify, BY_NAME.sni],
      scope: 'user',
      unit_dir,
      dbus_service_dir: dbus_dir,
      root: '/opt/dominux',
      uid: 0,
      run: runner,
      activation: true,
      print: noop,
    })
    assert.equal(code, 0)
    for (const name of ['org.freedesktop.Notifications.service', 'org.kde.StatusNotifierWatcher.service']) {
      assert.equal(await exists(`${dbus_dir}/${name}`), true, `${name} installed`)
      const parsed = parse_service_file(await readFile(`${dbus_dir}/${name}`, { encoding: 'utf8' }))
      assert.equal(parsed.ok, true)
    }
    const units = ['dominux-notify.service', 'dominux-notify.socket', 'dominux-sni.service', 'dominux-sni.socket']
    for (const name of units) {
      assert.equal(await exists(`${unit_dir}/${name}`), true, `${name} written`)
    }
    const without = await install_units({
      definitions: [BY_NAME.notify],
      scope: 'user',
      unit_dir: `${root}/user-plain`,
      dbus_service_dir: `${root}/dbus-plain`,
      root: '/opt/dominux',
      uid: 0,
      run: fake_runner(),
      print: noop,
    })
    assert.equal(without, 0)
    assert.equal(await exists(`${root}/dbus-plain/org.freedesktop.Notifications.service`), false)
    const uninstalled = await uninstall_units({
      definitions: [BY_NAME.notify, BY_NAME.sni],
      scope: 'user',
      unit_dir,
      dbus_service_dir: dbus_dir,
      uid: 0,
      run: fake_runner(),
      activation: true,
      print: noop,
    })
    assert.equal(uninstalled, 0)
    assert.equal(await exists(`${dbus_dir}/org.freedesktop.Notifications.service`), false)
    assert.equal(await exists(`${dbus_dir}/org.kde.StatusNotifierWatcher.service`), false)
    assert.equal(await exists(`${unit_dir}/dominux-notify.service`), false)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('dry-run prints activation writes without touching disk', async () => {
  const root = await temp_root()
  const printed = []
  try {
    const code = await install_units({
      definitions: [BY_NAME.notify, BY_NAME.sni],
      scope: 'user',
      unit_dir: `${root}/user`,
      dbus_service_dir: `${root}/dbus`,
      dryRun: true,
      activation: true,
      print: (line) => printed.push(line),
    })
    assert.equal(code, 0)
    assert.equal(await exists(`${root}/dbus/org.freedesktop.Notifications.service`), false)
    assert.ok(printed.some((line) => line.includes('org.freedesktop.Notifications.service')))
    assert.ok(printed.some((line) => line.includes('org.kde.StatusNotifierWatcher.service')))
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('canonical systemd notify/sni units match the renderer', async () => {
  const base = new URL('../systemd/', import.meta.url).pathname
  for (const name of ['notify', 'sni']) {
    const rendered = render_definition(BY_NAME[name])
    assert.equal(rendered.ok, true)
    for (const [filename, text] of Object.entries(rendered.files)) {
      assert.equal(await readFile(`${base}${filename}`, { encoding: 'utf8' }), text, `${filename} drifted`)
    }
  }
})

await test('a second control socket server refuses to steal a live socket and rebinds a stale one', async () => {
  const root = await temp_root()
  const path = `${root}/control`
  try {
    const first = await create_ipc_server({
      path,
      on_message: (client, frame) => ({ v: 1, type: 'reply', seq: frame.message.seq, ok: true, pong: true }),
    })
    assert.ok(!(first instanceof Error), first?.message)
    const second = await create_ipc_server({ path })
    assert.ok(second instanceof Error)
    assert.equal(second.code, 'already-running')
    const client = create_ipc_client({ path })
    assert.equal(await client.open(), null)
    const reply = await client.request({ type: 'ping' })
    assert.equal(reply.ok, true)
    assert.equal(reply.pong, true)
    await client.close()
    await first.close()

    const stale = await sock.socket_unix()
    const bound = await sock.bind_unix(stale, path, 0o600)
    assert.equal(bound, null, bound?.message)
    await sock.listen_unix(stale, 4)
    await sock.close(stale)
    assert.ok(!((await stat(path)) instanceof Error), 'stale socket file remains')
    const rebound = await create_ipc_server({ path })
    assert.ok(!(rebound instanceof Error), rebound?.message)
    assert.equal(rebound.standalone, true)
    await rebound.close()

    await writeFile(path, 'not a socket')
    const occupied = await create_ipc_server({ path })
    assert.ok(occupied instanceof Error)
    assert.equal(occupied.code, 'socket-path-occupied')
    assert.equal(await exists(path), true, 'a regular file is never unlinked')
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('sni watcher fails cleanly when another owner already holds a watcher name', async () => {
  const events = []
  const bus = fixture_sni_bus(events, (name) => ({ code: name === 'org.kde.StatusNotifierWatcher' ? 3 : 1 }))
  const watcher = create_watcher({ bus })
  const result = await watcher.start()
  assert.ok(result instanceof Error)
  assert.equal(result.code, 'name-taken')
  assert.deepEqual(events, [
    'name:org.freedesktop.StatusNotifierWatcher',
    'name:org.kde.StatusNotifierWatcher',
    'release:org.freedesktop.StatusNotifierWatcher',
  ])
  assert.equal(bus.handlers.length, 0, 'failed start removes its listeners')
})

await test('workers signal ready only after acquiring their bus names and refuse a duplicate start', async () => {
  const root = await temp_root()
  const sni_events = []
  const sni = await start_sni({
    runtime: root,
    ready: () => sni_events.push('ready'),
    log: noop,
  }, {
    runtime: root,
    bus: fixture_sni_bus(sni_events),
    icon_resolver: null,
  })
  assert.ok(!(sni instanceof Error), sni?.message)
  assert.deepEqual(sni_events, [
    'name:org.freedesktop.StatusNotifierWatcher',
    'name:org.kde.StatusNotifierWatcher',
    'ready',
  ])
  assert.equal((await stat(`${root}/sni/control`)).mode & 0o777, 0o600)

  const duplicate = await start_sni({ runtime: root, log: noop }, {
    runtime: root,
    bus: fixture_sni_bus([]),
    icon_resolver: null,
  })
  assert.ok(duplicate instanceof Error)
  assert.equal(duplicate.code, 'already-running')

  const notify_events = []
  const notify = await start_notify({
    runtime: root,
    ready: () => notify_events.push('ready'),
    log: noop,
  }, {
    runtime: root,
    bus: fixture_notify_bus(notify_events),
    popup_available: false,
    open_popup: null,
    icons: false,
  })
  assert.ok(!(notify instanceof Error), notify?.message)
  assert.deepEqual(notify_events, ['name:org.freedesktop.Notifications', 'ready'])
  assert.equal((await stat(`${root}/notify/control`)).mode & 0o777, 0o600)

  const notify_duplicate = await start_notify({ runtime: root, log: noop }, {
    runtime: root,
    bus: fixture_notify_bus([]),
    popup_available: false,
    open_popup: null,
    icons: false,
  })
  assert.ok(notify_duplicate instanceof Error)
  assert.equal(notify_duplicate.code, 'already-running')
  await sleep(1)
  await sni.close()
  await notify.close()
  await remove(root, { recursive: true })
})
