import { assert, test } from 'test:runner'
import { mkdir, remove, stat } from 'rt:io'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import {
  bind_notify_socket,
  close_notify_socket,
  create_notify_server,
  drain_notify,
  notify_payload,
  parse_notify,
} from '../src/service/notify.js'
import * as sock from '../src/backend/sock.js'
import { fake_child, fake_clock, flush_microtasks } from './fixtures/service/helpers.js'

const ROOTS = (root) => ({
  scope: 'session',
  session_id: 'notify',
  runtime: `${root}/run`,
  state: `${root}/state`,
  log: `${root}/log`,
})
const temp_dir = (label) => `/tmp/dom-notify-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async (predicate, timeout_ms = 3000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(15)
  }
  return await predicate()
}

const make_supervisor = (raw, options = {}) => {
  const normalized = normalize({ name: 'dbus', scope: 'session', exec: { binary: 'true' }, ready: 'immediate', ...raw })
  assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
  const plan = build_plan([normalized.definition], { known: [normalized.definition] })
  assert.equal(plan.ok, true, JSON.stringify(plan.errors))
  return { plan, definition: normalized.definition }
}

await test('notify payloads encode and parse sd_notify assignments', () => {
  const text = notify_payload({ ready: true, status: 'serving\nclients', stopping: true, watchdog: true, mainPid: 42 })
  assert.equal(text, 'READY=1\nSTATUS=serving clients\nSTOPPING=1\nWATCHDOG=1\nMAINPID=42')
  assert.deepEqual(parse_notify(text), {
    READY: '1',
    STATUS: 'serving clients',
    STOPPING: '1',
    WATCHDOG: '1',
    MAINPID: '42',
  })
  assert.deepEqual(parse_notify('garbage\n\nSTATUS=one\nSTATUS=two'), { STATUS: 'two' })
})

await test('the notify datagram binds at the per-service path, reads and cleans up', async () => {
  const root = temp_dir('bind')
  try {
    await mkdir(root)
    const path = `${root}/notify/audio.sock`
    const socket = await bind_notify_socket({ name: 'audio', path })
    assert.ok(!(socket instanceof Error), String(socket))
    const info = await stat(path)
    assert.equal(info.mode & 0o777, 0o600)
    assert.equal(await sock.send_dgram(path, 'READY=1\nSTATUS=up'), 17)
    await until(async () => (await sock.poll_ready(socket.fd, sock.POLLIN, 0)) === true)
    const messages = await drain_notify(socket)
    assert.equal(messages.length, 1)
    assert.equal(parse_notify(messages[0]).STATUS, 'up')
    await close_notify_socket(socket)
    const after = await stat(path).catch(() => null)
    assert.equal(after, null, 'close unlinks the notify socket')
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('create_notify_server delivers parsed fields', async () => {
  const root = temp_dir('server')
  try {
    await mkdir(root)
    const path = `${root}/notify/server.sock`
    const seen = []
    const server = await create_notify_server({ name: 'server', path }, {
      on_message: (fields) => seen.push(fields),
    })
    assert.ok(!(server instanceof Error), String(server))
    await sock.send_dgram(path, 'READY=1')
    await server.poll()
    assert.deepEqual(seen, [{ READY: '1' }])
    await server.stop()
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('the notify server start loop receives datagrams without polling and stops cleanly', async () => {
  const root = temp_dir('loop')
  try {
    await mkdir(root)
    const path = `${root}/notify/loop.sock`
    const seen = []
    const server = await create_notify_server({ name: 'loop', path }, {
      on_message: (fields) => seen.push(fields),
    })
    assert.ok(!(server instanceof Error), String(server))
    server.start()
    await sock.send_dgram(path, 'READY=1\nSTATUS=live')
    assert.equal(await until(() => seen.length === 1), true)
    assert.deepEqual(seen[0], { READY: '1', STATUS: 'live' })
    assert.equal(await server.stop(), null)
    assert.equal(await stat(path).catch(() => null), null)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('a real notify datagram drives READY, STATUS and STOPPING transitions', async () => {
  const root = temp_dir('supervisor')
  const roots = ROOTS(root)
  try {
    await mkdir(root)
    const { plan, definition } = make_supervisor({ name: 'dbus', ready: 'notify' })
    assert.equal(definition.ready, 'notify')
    const child = fake_child(500)
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'notify',
      spawn: async () => child,
      ensure_dir: async () => {},
      rotate_log: false,
      write_state: async () => {},
      sweep: false,
      bind_sockets: false,
      control: false,
    })
    let settled = false
    const start_promise = supervisor.start().then((value) => {
      settled = true
      return value
    })
    const path = `${roots.runtime}/notify/dbus.sock`
    assert.equal(await until(async () => (await stat(path).catch(() => null)) !== null), true)
    assert.equal(settled, false)
    await sock.send_dgram(path, 'READY=1\nSTATUS=serving')
    const started = await start_promise
    assert.equal(started.ok, true, JSON.stringify(started))
    assert.equal(supervisor.records().dbus.active, 'active')
    assert.equal(supervisor.records().dbus.status, 'serving')
    await sock.send_dgram(path, 'STATUS=busy')
    assert.equal(await until(() => supervisor.records().dbus.status === 'busy'), true)
    await sock.send_dgram(path, 'STOPPING=1')
    assert.equal(await until(() => supervisor.records().dbus.sub === 'stopping'), true)
    await supervisor.stop()
    assert.equal(supervisor.records().dbus.active, 'inactive')
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('watchdog notifications rearm the timer and a missed window marks watchdog-timeout', async () => {
  const root = temp_dir('watchdog')
  const roots = ROOTS(root)
  try {
    await mkdir(root)
    const { plan } = make_supervisor({ name: 'dbus', ready: 'immediate', watchdogSec: 2 })
    const clock = fake_clock()
    let child = null
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'wd',
      clock,
      spawn: async () => {
        child = fake_child(600)
        return child
      },
      ensure_dir: async () => {},
      rotate_log: false,
      write_state: async () => {},
      sweep: false,
      bind_sockets: false,
      bind_notify: false,
      control: false,
    })
    await supervisor.start()
    assert.equal(supervisor.records().dbus.active, 'active')
    await clock.advance(3000)
    assert.equal(supervisor.notify('dbus', 'WATCHDOG=1'), true)
    await clock.advance(3000)
    assert.equal(supervisor.records().dbus.active, 'active', 'rearmed by WATCHDOG=1')
    await clock.advance(1001)
    await flush_microtasks()
    const record = supervisor.records().dbus
    assert.equal(record.active, 'failed')
    assert.equal(record.lastError, 'watchdog-timeout')
    assert.ok(child.kills.includes('SIGTERM'))
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('notify readiness timeout marks readiness-timeout', async () => {
  const root = temp_dir('timeout')
  const roots = ROOTS(root)
  try {
    await mkdir(root)
    const { plan } = make_supervisor({ name: 'dbus', ready: 'notify', readyTimeoutSec: 1, restart: 'no' })
    const clock = fake_clock()
    let child = null
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'to',
      clock,
      spawn: async () => {
        child = fake_child(700)
        return child
      },
      ensure_dir: async () => {},
      rotate_log: false,
      write_state: async () => {},
      sweep: false,
      bind_sockets: false,
      bind_notify: false,
      control: false,
    })
    const starting = supervisor.start()
    for (let i = 0; i < 20 && child === null; i++) await flush_microtasks()
    await clock.advance(1000)
    const result = await starting
    assert.deepEqual(result.failed, ['dbus'])
    assert.equal(supervisor.records().dbus.lastError, 'readiness-timeout')
    assert.ok(child.kills.includes('SIGTERM'))
  } finally {
    await remove(root, { recursive: true })
  }
})
