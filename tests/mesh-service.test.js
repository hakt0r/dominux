import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import { run_mesh, start_mesh } from '../src/subsystems/mesh/index.js'
import { control_path, control_request } from '../src/mesh/control.js'
import { create_source } from '../src/mesh/source.js'
import { load_backend } from '../src/backend/mesh.js'
import { encode_token, validate_config } from '../src/mesh/config.js'

let counter = 0
const roots = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const temp_root = async () => {
  const root = `/tmp/dm-mesh-svc-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup_roots = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const TOKEN = encode_token(Uint8Array.from({ length: 32 }, (_, index) => index + 1))

const WINDOW_META = {
  window: 'desktop-a/1/0x400001',
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 0, y: 0, width: 10, height: 10, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
}

const wait_for = async (predicate, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(2)
  }
  return false
}

await test('start_mesh binds mesh/control, signals ready and serves status/list/share', async () => {
  const runtime = await temp_root()
  let ready_calls = 0
  const ctx = {
    runtime,
    state: `${runtime}/state`,
    log: () => {},
    ready: () => {
      ready_calls += 1
    },
  }
  const source = create_source({ windows: [WINDOW_META] })
  const handle = await start_mesh(ctx, {
    config: {
      id: 'desktop-a',
      listen: '127.0.0.1:7444',
      peers: { laptop: { address: '127.0.0.1:7444', token: TOKEN, allow_input: true, allow_clipboard: true } },
    },
    manager_options: { listen: false, source },
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(ready_calls, 1)
  const path = control_path(runtime)
  assert.equal(handle.control.path, path)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const status = await control_request({ path, request: { id: 1, op: 'status' } })
  assert.equal(status.ok, true)
  assert.equal(status.id, 1)
  assert.equal(status.node, 'desktop-a')
  const listed = await control_request({ path, request: { id: 2, op: 'list' } })
  assert.equal(listed.ok, true)
  assert.equal(listed.windows.length, 1)
  const shared = await control_request({ path, request: { id: 3, op: 'share', window: '0x400001', peers: ['laptop'] } })
  assert.equal(shared.ok, true)
  assert.equal(shared.window, 'desktop-a/1/0x400001')
  const log = await control_request({ path, request: { id: 4, op: 'log', limit: 2 } })
  assert.equal(log.ok, true)
  assert.ok(Array.isArray(log.events))
  await handle.close()
  await handle.close()
  assert.ok(handle.closed)
  assert.equal(handle.manager.stopped, true)
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup_roots()
})

await test('run_mesh stays resident until SIGTERM abort and cleans up the socket', async () => {
  const runtime = await temp_root()
  const controller = new AbortController()
  let ready_calls = 0
  const ctx = {
    runtime,
    state: `${runtime}/state`,
    signal: controller.signal,
    ready: () => {
      ready_calls += 1
    },
  }
  const running = run_mesh(ctx, {
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: {} },
    manager_options: { listen: false },
  })
  const path = control_path(runtime)
  assert.ok(await wait_for(() => ready_calls === 1 && running !== null))
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const status = await control_request({ path, request: { id: 1, op: 'status' } })
  assert.equal(status.ok, true)
  controller.abort()
  await running
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup_roots()
})

await test('an inherited control fd is used and left in place on shutdown', async () => {
  const runtime = await temp_root()
  const path = control_path(runtime)
  await mkdir(`${runtime}/mesh`)
  const ops = await load_backend()
  const bound = await ops.listen_unix({ path, mode: 0o600, backlog: 4 })
  assert.ok(!(bound instanceof Error), bound?.message)
  let ready = false
  const ctx = {
    runtime,
    ready: () => {
      ready = true
    },
    listen: (name) => (name === 'control' ? bound.fd : null),
  }
  const handle = await start_mesh(ctx, {
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: {} },
    manager_options: { listen: false },
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(ready, true)
  const status = await control_request({ path, request: { id: 1, op: 'status' } })
  assert.equal(status.ok, true)
  await handle.close()
  await sleep(5)
  const remaining = await stat(path).catch((error) => error)
  assert.ok(!(remaining instanceof Error))
  await ops.close(bound.fd).catch(() => {})
  await cleanup_roots()
})

await test('config is loaded from mesh.json, defaults on missing and fails on invalid', async () => {
  const runtime = await temp_root()
  const config_home = `${runtime}/config`
  await mkdir(`${config_home}/dominux`)
  const config_path = `${config_home}/dominux/mesh.json`
  const valid = validate_config({ id: 'desktop-a', listen: '127.0.0.1:7444', peers: {} })
  assert.ok(valid.ok)
  await writeFile(config_path, `${JSON.stringify(valid.config)}\n`)
  const loaded = await start_mesh(
    { runtime, env: { XDG_CONFIG_HOME: config_home }, ready: () => {} },
    { manager_options: { listen: false } },
  )
  assert.ok(!(loaded instanceof Error), loaded?.message)
  assert.equal(loaded.config.id, 'desktop-a')
  await loaded.close()

  const missing = await start_mesh(
    { runtime, env: { XDG_CONFIG_HOME: `${runtime}/empty` }, ready: () => {} },
    { manager_options: { listen: false } },
  )
  assert.ok(!(missing instanceof Error), missing?.message)
  assert.equal(missing.config.id, 'dominux')
  await missing.close()

  await writeFile(config_path, '{bad json')
  const invalid = await start_mesh(
    { runtime, env: { XDG_CONFIG_HOME: config_home }, ready: () => {} },
    { manager_options: { listen: false } },
  )
  assert.ok(invalid instanceof Error)
  assert.ok(invalid.message.includes('mesh config'))
  await cleanup_roots()
})

await test('worker lifecycle with a fake manager and standalone control handler', async () => {
  const runtime = await temp_root()
  const calls = []
  const fake_manager = {
    start: async () => {
      calls.push('start')
      return { ok: true, address: null }
    },
    stop: async () => {
      calls.push('stop')
      return { ok: true }
    },
  }
  let ready = 0
  const ctx = {
    runtime,
    ready: () => {
      ready += 1
    },
  }
  const handle = await start_mesh(ctx, {
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: {} },
    manager: fake_manager,
    handler: async (request) => ({ id: request.id, ok: true, op: request.op }),
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(ready, 1)
  assert.deepEqual(calls, ['start'])
  const response = await control_request({ path: control_path(runtime), request: { id: 9, op: 'status' } })
  assert.equal(response.ok, true)
  assert.equal(response.id, 9)
  assert.equal(response.op, 'status')
  await handle.close()
  assert.deepEqual(calls, ['start', 'stop'])
  await cleanup_roots()
})

await test('a host-bound listen starts with policy status and cleans the manager', async () => {
  const runtime = await temp_root()
  const handle = await start_mesh(
    { runtime, ready: () => {} },
    { config: { id: 'desktop-a', listen: '0.0.0.0:7444', peers: {} }, manager_options: { port: 0 } },
  )
  assert.ok(!(handle instanceof Error), handle?.message)
  const status = await control_request({ path: control_path(runtime), request: { id: 1, op: 'status' } })
  assert.equal(status.ok, true)
  assert.equal(status.policy.loopback, false)
  assert.equal(status.policy.wildcard, true)
  assert.equal(status.policy.token_auth_required, true)
  await handle.close()
  assert.equal(handle.manager.stopped, true)
  await cleanup_roots()
})
