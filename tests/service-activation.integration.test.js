import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat } from 'rt:io'
import { execPath } from 'rt:process'
import 'rt:systemd'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { is_socket_stat } from '../src/service/activation.js'
import * as sock from '../src/backend/sock.js'

const WORKER = new URL('./fixtures/service/activation-worker.js', import.meta.url).pathname
const CLI_ENTRY = new URL('../tools/dominux.js', import.meta.url).pathname
const SHIM = new URL('../native/libdominux.so', import.meta.url).pathname
const EXE_MODULES = `${execPath().replace(/\/[^/]*$/, '')}/modules`
const FULL_MODULES = await stat(EXE_MODULES).catch(() => null) === null ? {} : { JSREX_MODULES: EXE_MODULES }
const temp_dir = (label) => `/tmp/dom-i-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async (predicate, timeout_ms = 8000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(25)
  }
  return await predicate()
}

const def = (raw) => {
  const normalized = normalize({
    scope: 'session',
    kind: 'daemon',
    ready: 'notify',
    restart: 'no',
    readyTimeoutSec: 5,
    ...raw,
  })
  assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
  return normalized.definition
}

const plan_of = (definition, argv) => {
  const unit = { name: definition.name, definition, argv }
  const plan = build_plan([unit], { known: [definition] })
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  return plan
}

const echo_roundtrip = async (path) => {
  const client = await sock.connect_unix(path)
  assert.ok(typeof client === 'number', String(client))
  assert.equal(await sock.send_all(client, new TextEncoder().encode('ping')), 4)
  let received = ''
  const deadline = Date.now() + 4000
  while (received.length < 4 && Date.now() < deadline) {
    const ready = await sock.poll_ready(client, sock.POLLIN, 0)
    if (ready === true) {
      const chunk = await sock.recv_chunk(client, 64)
      if (chunk !== null && !(chunk instanceof Error) && !chunk.eof) received += new TextDecoder().decode(chunk.bytes)
    } else {
      await sleep(10)
    }
  }
  await sock.close(client)
  assert.equal(received, 'ping')
}

await test('a supervisor binds the listener and notify socket, hands fd 3 to a real worker and unlinks on stop', async () => {
  const root = temp_dir('fd3')
  const roots = {
    scope: 'session',
    session_id: 'integ',
    runtime: `${root}/run`,
    state: `${root}/state`,
    log: `${root}/log`,
  }
  try {
    await mkdir(root)
    const definition = def({
      name: 'echo',
      exec: { binary: '/bin/true' },
      sockets: [{ name: 'echo', path: 'echo.sock', mode: 0o600, activation: 'eager' }],
      env: { FIXTURE_STATUS: 'serving' },
    })
    const plan = plan_of(definition, [execPath(), 'run', WORKER])
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'integ',
      base_env: { DOMINUX_SHIM: SHIM, ...FULL_MODULES },
      sweep: false,
      control: false,
      poll_interval_ms: 10,
    })
    try {
      const started = await supervisor.start()
      assert.equal(
        started.ok,
        true,
        JSON.stringify(started) + ' ' + JSON.stringify(supervisor.records()) + ' ' +
          await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => 'nolog'),
      )
      const record = supervisor.records().echo
      assert.equal(record.active, 'active')
      assert.equal(await until(() => supervisor.records().echo.status === 'serving'), true)
      const socket_path = `${roots.runtime}/echo.sock`
      const info = await stat(socket_path)
      assert.equal(is_socket_stat(info), true)
      assert.equal(
        await until(async () => {
          const text = await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => '')
          return text.includes('fixture-activation source=dominux fd=3')
        }),
        true,
        await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => ''),
      )
      await echo_roundtrip(socket_path)
      await supervisor.stop()
      assert.equal(supervisor.records().echo.active, 'inactive')
      assert.equal(await stat(socket_path).catch(() => null), null, 'stop unlinks supervisor-owned sockets')
      const notify_info = await stat(`${roots.runtime}/notify/echo.sock`).catch(() => null)
      assert.equal(notify_info, null, 'stop removes the notify datagram')
    } finally {
      await supervisor.stop().catch(() => null)
    }
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('an on-demand listener starts the worker only on the first connection', async () => {
  const root = temp_dir('ondemand')
  const roots = {
    scope: 'session',
    session_id: 'ond',
    runtime: `${root}/run`,
    state: `${root}/state`,
    log: `${root}/log`,
  }
  try {
    await mkdir(root)
    const definition = def({
      name: 'lazy',
      exec: { binary: '/bin/true' },
      sockets: [{ name: 'echo', path: 'lazy.sock', mode: 0o600, activation: 'on-demand' }],
    })
    const plan = plan_of(definition, [execPath(), 'run', WORKER])
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'ond',
      base_env: { DOMINUX_SHIM: SHIM, ...FULL_MODULES },
      sweep: false,
      control: false,
      poll_interval_ms: 10,
    })
    try {
      const started = await supervisor.start()
      assert.equal(started.ok, true, JSON.stringify(started))
      assert.equal(supervisor.records().lazy.active, 'inactive')
      assert.equal(supervisor.records().lazy.sub, 'waiting')
      const socket_path = `${roots.runtime}/lazy.sock`
      assert.equal(is_socket_stat(await stat(socket_path)), true)
      const text = await readFile(`${roots.log}/lazy.log`, { encoding: 'utf8' }).catch(() => '')
      assert.ok(!text.includes('fixture-ready'), 'the worker has not been spawned yet')
      const client = await sock.connect_unix(socket_path)
      assert.ok(typeof client === 'number', String(client))
      assert.equal(
        await until(() => supervisor.records().lazy.active === 'active'),
        true,
        JSON.stringify(supervisor.records()) + ' ' +
          await readFile(`${roots.log}/lazy.log`, { encoding: 'utf8' }).catch(() => ''),
      )
      assert.equal(await sock.send_all(client, new TextEncoder().encode('ping')), 4)
      let received = ''
      const deadline = Date.now() + 3000
      while (received.length < 4 && Date.now() < deadline) {
        const ready = await sock.poll_ready(client, sock.POLLIN, 0)
        if (ready === true) {
          const chunk = await sock.recv_chunk(client, 64)
          if (chunk !== null && !(chunk instanceof Error) && !chunk.eof) {
            received += new TextDecoder().decode(chunk.bytes)
          }
        } else await sleep(10)
      }
      await sock.close(client)
      assert.equal(received, 'ping')
      await supervisor.stop()
      assert.equal(await stat(socket_path).catch(() => null), null)
    } finally {
      await supervisor.stop().catch(() => null)
    }
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('the builtin worker rt:systemd.notify reaches the supervisor notify datagram', async () => {
  const root = temp_dir('builtin')
  const roots = {
    scope: 'session',
    session_id: 'builtin',
    runtime: `${root}/run`,
    state: `${root}/state`,
    log: `${root}/log`,
  }
  try {
    await mkdir(root)
    const definition = def({
      name: 'dbus',
      exec: { builtin: 'dbus' },
      ready: 'notify',
    })
    const plan = plan_of(definition, [execPath(), 'run', CLI_ENTRY, 'service', 'exec', 'dbus'])
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'builtin',
      base_env: { DOMINUX_SHIM: SHIM, ...FULL_MODULES },
      sweep: false,
      control: false,
      poll_interval_ms: 10,
    })
    try {
      const started = await supervisor.start()
      assert.equal(started.ok, true, JSON.stringify(started))
      assert.equal(supervisor.records().dbus.active, 'active')
      assert.equal(supervisor.records().dbus.ready, true)
      await supervisor.stop()
      assert.equal(supervisor.records().dbus.active, 'inactive')
      assert.equal(supervisor.records().dbus.exitCode, 0)
    } finally {
      await supervisor.stop().catch(() => null)
    }
  } finally {
    await remove(root, { recursive: true })
  }
})
