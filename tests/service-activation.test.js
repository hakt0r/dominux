import { assert, test } from 'test:runner'
import { mkdir, remove, stat, writeFile } from 'rt:io'
import { Command, execPath } from 'rt:process'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { normalize } from '../src/service/definition.js'
import { prepare_service_listeners } from '../src/service/supervisor-sockets.js'
import {
  activation_environment,
  close_listeners,
  create_listener,
  create_worker_activation,
  DEFAULT_BACKLOG,
  inspect_socket_path,
  listen_fds,
  listener_fds,
  listener_map,
  parse_activation_env,
  require_listener,
  standalone_listener,
  unlink_listeners,
} from '../src/service/activation.js'
import { run_worker } from '../src/service/worker.js'
import * as sock from '../src/backend/sock.js'

const temp_dir = (label) => `/tmp/dom-act-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const SHIM = new URL('../native/libdominux.so', import.meta.url).pathname
const WORKER = new URL('./fixtures/service/activation-worker.js', import.meta.url).pathname

await test('activation env parses systemd when LISTEN_PID matches and dominux otherwise', async () => {
  const systemd = parse_activation_env({
    LISTEN_PID: '123',
    LISTEN_FDS: '2',
    LISTEN_FDNAMES: 'bus:control',
  }, { pid: 123 })
  assert.equal(systemd.source, 'systemd')
  assert.equal(systemd.count, 2)
  assert.deepEqual(systemd.names, ['bus', 'control'])
  assert.deepEqual(systemd.fds, [{ name: 'bus', fd: 3 }, { name: 'control', fd: 4 }])

  const fallback = parse_activation_env({
    LISTEN_PID: '999',
    LISTEN_FDS: '1',
    LISTEN_FDNAMES: 'ignored',
    DOMINUX_ACTIVATION: '1',
    DOMINUX_LISTEN_FDS: '1',
    DOMINUX_LISTEN_NAMES: 'echo',
  }, { pid: 123 })
  assert.equal(fallback.source, 'dominux')
  assert.deepEqual(fallback.fds, [{ name: 'echo', fd: 3 }])

  const none = parse_activation_env({ DOMINUX_ACTIVATION: '0', DOMINUX_LISTEN_FDS: '1' }, { pid: 123 })
  assert.equal(none.source, 'none')
  assert.equal(none.count, 0)
  assert.deepEqual(none.fds, [])

  const async_parse = await listen_fds({ LISTEN_PID: '123', LISTEN_FDS: '1', LISTEN_FDNAMES: 'bus' }, { pid: 123 })
  assert.equal(async_parse.source, 'systemd')
})

await test('worker-side listen(name) maps declared names to fd 3+ and rejects a missing socket with exit code 2', async () => {
  const activation = await create_worker_activation({
    DOMINUX_ACTIVATION: '1',
    DOMINUX_LISTEN_FDS: '2',
    DOMINUX_LISTEN_NAMES: 'bus:pulse',
  })
  assert.equal(activation.listen('bus'), 3)
  assert.equal(activation.listen('pulse'), 4)
  assert.equal(require_listener(activation, 'bus'), 3)
  assert.equal(listener_map(activation).get('pulse'), 4)
  const missing = require_listener(activation, 'missing')
  assert.ok(missing instanceof Error)
  assert.equal(missing.exitCode, 2)
  let thrown = null
  try {
    activation.listen('missing')
  } catch (error) {
    thrown = error
  }
  assert.equal(thrown?.exitCode, 2)
  const none = await create_worker_activation({})
  assert.equal(none.listen('bus'), null)
})

await test('the stale-socket algorithm refuses non-sockets, marks live owners external and rebinds refused sockets', async () => {
  const root = temp_dir('stale')
  try {
    await mkdir(root)
    const roots = { runtime: root }
    const spec = { name: 'echo', path: `${root}/echo.sock`, mode: 0o600, activation: 'eager' }
    const plain = `${root}/plain.sock`
    await writeFile(plain, 'not a socket')
    const occupied = await create_listener({ ...spec, path: plain }, roots)
    assert.equal(occupied.ok, false)
    assert.equal(occupied.code, 'socket-path-occupied')
    assert.equal((await stat(plain)).is_file, true, 'never unlink a regular file')

    const first = await create_listener(spec, roots)
    assert.equal(first.ok, true, JSON.stringify(first))
    assert.equal(first.state, 'owned')
    assert.equal(first.listener.name, 'echo')
    const live = await create_listener(spec, roots)
    assert.equal(live.ok, true)
    assert.equal(live.state, 'external')
    await close_listeners([first.listener])
    await unlink_listeners([first.listener])

    const stale = await create_listener(spec, roots)
    assert.equal(stale.ok, true, JSON.stringify(stale))
    assert.equal(stale.state, 'owned')
    await sock.close(stale.listener.fd)
    const before = await stat(spec.path)
    assert.equal((before.mode & 0o170000) === 0o140000, true, 'socket file remains')
    const rebound = await create_listener(spec, roots)
    assert.equal(rebound.ok, true, JSON.stringify(rebound))
    assert.equal(rebound.state, 'owned')
    await close_listeners([rebound.listener])
    await unlink_listeners([rebound.listener])

    const denied = await inspect_socket_path(plain, {
      stat: async () => ({ mode: 0o140000 }),
      probe_connect: async () => ({ state: 'permission' }),
    })
    assert.equal(denied.ok, false)
    assert.equal(denied.code, 'socket-permission')
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('activation_environment preserves fd order and names', async () => {
  const root = temp_dir('env')
  try {
    await mkdir(root)
    const roots = { runtime: root }
    const a = await create_listener({ name: 'first', path: `${root}/a.sock`, mode: 0o600, activation: 'eager' }, roots)
    const b = await create_listener(
      { name: 'second', path: `${root}/b.sock`, mode: 0o600, activation: 'on-demand' },
      roots,
    )
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    const listeners = [a.listener, b.listener]
    assert.deepEqual(listener_fds(listeners), [a.listener.fd, b.listener.fd])
    assert.deepEqual(activation_environment(listeners), {
      DOMINUX_ACTIVATION: '1',
      DOMINUX_LISTEN_FDS: '2',
      DOMINUX_LISTEN_NAMES: 'first:second',
    })
    assert.deepEqual(activation_environment([]), {})
    await close_listeners(listeners)
    await unlink_listeners(listeners)
    assert.equal(DEFAULT_BACKLOG, 64)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('the supervisor binds declared sockets only for builtin workers, not system binaries', async () => {
  const root = temp_dir('external')
  try {
    await mkdir(root)
    const normalized = normalize(BY_NAME.audio)
    assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
    const roots = { runtime: root }
    const system = await prepare_service_listeners(
      { definition: normalized.definition, unit: { mode: 'system' }, listeners: [] },
      roots,
      {},
    )
    assert.equal(system.ok, true, JSON.stringify(system))
    assert.deepEqual(system.listeners, [])
    assert.equal(await stat(`${root}/pulse/native`).catch(() => null), null)
    assert.equal(await stat(`${root}/pipewire-0`).catch(() => null), null)
    const builtin = await prepare_service_listeners(
      { definition: normalized.definition, unit: { mode: 'builtin' }, listeners: [] },
      roots,
      {},
    )
    assert.equal(builtin.ok, true, JSON.stringify(builtin))
    assert.equal(builtin.listeners.length, 2)
    await close_listeners(builtin.listeners)
    await unlink_listeners(builtin.listeners)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('standalone_listener self-binds a declared socket and refuses a live owner', async () => {
  const root = temp_dir('standalone')
  try {
    await mkdir(root)
    const roots = { runtime: root }
    const socket = { name: 'pulse', path: 'pulse/native', mode: 0o600, activation: 'eager' }
    const listener = await standalone_listener(socket, roots)
    assert.ok(!(listener instanceof Error), String(listener))
    assert.equal(listener.name, 'pulse')
    assert.equal(listener.owned, true)
    const info = await stat(`${root}/pulse/native`)
    assert.equal((info.mode & 0o170000) === 0o140000, true)
    const second = await standalone_listener(socket, roots)
    assert.ok(second instanceof Error)
    await close_listeners([listener])
    await unlink_listeners([listener])
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('worker ctx.listen reports a missing activated socket as exit code 2', async () => {
  const code = await run_worker('dbus', {
    env: {
      DOMINUX_RUNTIME_DIR: '/tmp/dom-act-worker',
      DOMINUX_SERVICE_STATE_DIR: '/tmp/dom-act-worker-state',
      DOMINUX_SERVICE: 'dbus',
      DOMINUX_SCOPE: 'session',
      DOMINUX_ACTIVATION: '1',
      DOMINUX_LISTEN_FDS: '1',
      DOMINUX_LISTEN_NAMES: 'other',
    },
    install_signals: () => () => {},
    worker: (ctx) => {
      ctx.listen('bus')
      return Promise.resolve(0)
    },
  })
  assert.equal(code, 2)
})

await test('a worker with activation env and a missing declared socket exits 2', async () => {
  const root = temp_dir('missing')
  try {
    await mkdir(root)
    const result = await new Command(execPath(), {
      args: ['run', WORKER],
      env: {
        DOMINUX_SHIM: SHIM,
        DOMINUX_ACTIVATION: '1',
        DOMINUX_LISTEN_FDS: '1',
        DOMINUX_LISTEN_NAMES: 'other',
        DOMINUX_RUNTIME_DIR: root,
        DOMINUX_SERVICE_STATE_DIR: root,
      },
      stdout: { encoding: 'utf8' },
      stderr: { encoding: 'utf8' },
      stdin: 'null',
    }).output()
    assert.equal(result.code, 2)
    assert.ok(result.stderr.includes('missing activated socket echo'), result.stderr)
  } finally {
    await remove(root, { recursive: true })
  }
})
