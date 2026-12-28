import { test, assert } from 'test:runner'
import { mkdir, remove, stat, writeFile } from 'rt:io'
import { run_dbus as run_bus } from '../src/subsystems/dbus/index.js'
import { connect } from '../src/dbus/bus.js'
import { create_activator } from '../src/dbusd/activator.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_control_server } from '../src/service/control.js'
import { load_shim } from '../src/backend/shim.js'
import * as sock from '../src/backend/sock.js'
import {
  DRIVER_INTERFACE,
  DRIVER_NAME,
  DRIVER_PATH,
  ERROR_NAMES,
} from '../src/dbusd/errors.js'

const GUID = '0123456789abcdef0123456789abcdef'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const temp_dir = (label) => `/tmp/dom-dbusd-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const deferred = () => {
  const { promise, resolve, reject } = Promise.withResolvers()
  promise.catch(() => {})
  return { promise, resolve, reject }
}

const make_listener = async (path) => {
  const fd = await sock.socket_unix()
  assert.ok(typeof fd === 'number', String(fd))
  const bound = await sock.bind_unix(fd, path, 0o600)
  assert.equal(bound, null, bound?.message)
  const listening = await sock.listen_unix(fd, 16)
  assert.equal(listening, null, listening?.message)
  return fd
}

const start_worker = (options) => {
  const controller = new AbortController()
  const ready = deferred()
  const running = run_bus({
    ...options,
    signal: controller.signal,
    ready: () => ready.resolve(),
    sleep: () => sleep(5),
  })
  running.catch((error) => ready.reject(error))
  return { controller, running, ready: ready.promise }
}

const get_id = async (path) => {
  const bus = await connect({ address: `unix:path=${path}`, timeout: 3000 })
  assert.ok(!(bus instanceof Error), bus?.message)
  try {
    const reply = await bus.call({
      destination: DRIVER_NAME,
      path: DRIVER_PATH,
      interface: DRIVER_INTERFACE,
      member: 'GetId',
    })
    assert.ok(!(reply instanceof Error), reply?.message)
    assert.deepEqual(reply, [GUID])
  } finally {
    await bus.close()
  }
}

const env_for = (root, extra = {}) => ({
  DOMINUX_RUNTIME_DIR: root,
  DOMINUX_SCOPE: 'session',
  ...extra,
})

await test('an inherited bus fd is used without binding, survives worker restart and is never unlinked by the worker', async () => {
  const root = temp_dir('inherit')
  try {
    await mkdir(root)
    const socket_path = `${root}/supervisor.sock`
    const declared_path = `${root}/bus`
    const owner_fd = await make_listener(socket_path)
    const shim = await load_shim()
    try {
      const first_fd = await shim.dup(owner_fd)
      const first = start_worker({
        env: env_for(root, { DOMINUX_DBUS_SOCKET: declared_path }),
        guid: GUID,
        service_dirs: [],
        listen: (name) => {
          if (name !== 'bus') throw Object.assign(new Error(`missing activated socket ${name}`), { exitCode: 2 })
          return first_fd
        },
      })
      await first.ready
      assert.equal(await stat(declared_path).catch(() => null), null)
      await get_id(socket_path)
      first.controller.abort()
      await first.running
      assert.notEqual(await stat(socket_path).catch(() => null), null)

      const second_fd = await shim.dup(owner_fd)
      const second = start_worker({
        env: env_for(root, { DOMINUX_DBUS_SOCKET: declared_path }),
        guid: GUID,
        service_dirs: [],
        listen: (name) => {
          if (name !== 'bus') throw Object.assign(new Error(`missing activated socket ${name}`), { exitCode: 2 })
          return second_fd
        },
      })
      await second.ready
      await get_id(socket_path)
      second.controller.abort()
      await second.running
      assert.equal(await stat(declared_path).catch(() => null), null)
    } finally {
      await sock.close(owner_fd)
      await remove(socket_path).catch(() => {})
    }
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('system scope accepts the catalog socket name system when bus is absent', async () => {
  const root = temp_dir('system-name')
  try {
    await mkdir(root)
    const socket_path = `${root}/system.sock`
    const owner_fd = await make_listener(socket_path)
    const shim = await load_shim()
    const worker_fd = await shim.dup(owner_fd)
    const started = start_worker({
      env: {
        DOMINUX_RUNTIME_DIR: root,
        DOMINUX_SCOPE: 'system',
        DOMINUX_ACTIVATION: '1',
        DOMINUX_LISTEN_FDS: '1',
        DOMINUX_LISTEN_NAMES: 'system',
      },
      guid: GUID,
      policy_dir: `${root}/policy`,
      policy_enforce_permissions: false,
      service_dirs: [],
      uid: 0,
      listen: (name) => {
        if (name !== 'system') throw Object.assign(new Error(`missing activated socket ${name}`), { exitCode: 2 })
        return worker_fd
      },
    })
    try {
      await started.ready
      const bus = await connect({ address: `unix:path=${socket_path}`, timeout: 3000 })
      assert.ok(!(bus instanceof Error), bus?.message)
      try {
        const reply = await bus.call({
          destination: DRIVER_NAME,
          path: DRIVER_PATH,
          interface: DRIVER_INTERFACE,
          member: 'GetId',
        })
        assert.deepEqual(reply, [GUID])
      } finally {
        await bus.close()
      }
    } finally {
      started.controller.abort()
      await started.running
      await sock.close(owner_fd)
    }
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('standalone self-bind replaces a stale socket, refuses a live one and refuses non-socket paths', async () => {
  const root = temp_dir('bind')
  try {
    await mkdir(root)
    const socket_path = `${root}/bus`
    const stale_fd = await make_listener(socket_path)
    await sock.close(stale_fd)
    assert.notEqual(await stat(socket_path).catch(() => null), null)
    const stale = start_worker({
      env: env_for(root, { DOMINUX_DBUS_SOCKET: socket_path }),
      guid: GUID,
      service_dirs: [],
    })
    await stale.ready
    await get_id(socket_path)
    stale.controller.abort()
    await stale.running
    assert.equal(await stat(socket_path).catch(() => null), null)

    const live_path = `${root}/live`
    const live_fd = await make_listener(live_path)
    try {
      const live = await run_bus({
        env: env_for(root, { DOMINUX_DBUS_SOCKET: live_path }),
        guid: GUID,
        service_dirs: [],
        sleep: () => sleep(5),
      }).then(() => null, (error) => error)
      assert.ok(live instanceof Error)
      assert.match(live.message, /owned by another process/)
      assert.notEqual(await stat(live_path).catch(() => null), null)
    } finally {
      await sock.close(live_fd)
    }
    await remove(live_path).catch(() => {})

    const occupied_path = `${root}/occupied`
    await writeFile(occupied_path, 'not a socket')
    const occupied = await run_bus({
      env: env_for(root, { DOMINUX_DBUS_SOCKET: occupied_path }),
      guid: GUID,
      service_dirs: [],
      sleep: () => sleep(5),
    }).then(() => null, (error) => error)
    assert.ok(occupied instanceof Error)
    assert.match(occupied.message, /not a socket/)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('run_bus rejects an invalid system policy at startup with exit code 2', async () => {
  const root = temp_dir('policy')
  try {
    await mkdir(`${root}/policy`)
    await writeFile(`${root}/policy/10.json`, '{ not json')
    const error = await run_bus({
      env: {
        DOMINUX_RUNTIME_DIR: root,
        DOMINUX_SCOPE: 'system',
        DOMINUX_DBUS_SOCKET: `${root}/bus`,
      },
      guid: GUID,
      policy_dir: `${root}/policy`,
      service_dirs: [],
      transport: create_loopback_transport(),
      sleep: () => sleep(1),
    }).then(() => null, (failure) => failure)
    assert.ok(error instanceof Error)
    assert.equal(error.exitCode, 2)
    assert.match(error.message, /invalid system policy/)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('the supervisor control socket protocol drives activation through the default backend', async () => {
  const root = temp_dir('control')
  try {
    await mkdir(root)
    const calls = []
    const control = await create_control_server({
      path: `${root}/service.sock`,
      control: {
        start: async (name, options) => {
          calls.push([name, options?.timeout_ms])
          if (name === 'missing-unit') throw Object.assign(new Error('unknown unit'), { code: 'failed' })
          return { name, active: 'active', manager: 'session' }
        },
      },
      poll_ms: 5,
    })
    assert.ok(!(control instanceof Error), String(control))
    assert.equal(await control.start(), null)
    try {
      const entry = {
        name: 'org.control.Test',
        argv: ['/bin/true'],
        exec: '/bin/true',
        user: null,
        systemdService: null,
        assumedAppArmorLabel: null,
        dominuxService: 'helper-unit',
        path: '/services/control.service',
      }
      const registry = {
        names: () => [entry.name],
        get: (name) => (name === entry.name ? entry : null),
        has: (name) => name === entry.name,
        reload: async () => null,
      }
      const activator = create_activator({
        scope: 'session',
        runtime: root,
        socket_path: `${root}/bus`,
        registry,
        backend: 'supervisor',
        timeout_ms: 1500,
        wait_for_name: async () => true,
        has_owner: () => false,
      })
      const result = await activator.start(entry.name)
      assert.equal(result.ok, true, result.message)
      assert.equal(result.status, 'started')
      assert.deepEqual(calls, [['helper-unit', undefined]])
      const failure_entry = { ...entry, name: 'org.control.Fail', dominuxService: 'missing-unit' }
      const failing = create_activator({
        scope: 'session',
        runtime: root,
        socket_path: `${root}/bus`,
        registry: {
          names: () => [failure_entry.name],
          get: (name) => (name === failure_entry.name ? failure_entry : null),
          has: (name) => name === failure_entry.name,
          reload: async () => null,
        },
        backend: 'supervisor',
        timeout_ms: 500,
        wait_for_name: async () => true,
        has_owner: () => false,
      })
      const failed = await failing.start(failure_entry.name)
      assert.ok(failed instanceof Error)
      assert.equal(failed.dbusName, ERROR_NAMES.SpawnFailed)
    } finally {
      await control.stop()
    }
  } finally {
    await remove(root, { recursive: true })
  }
})
