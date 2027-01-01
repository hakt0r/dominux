import { assert, test } from 'test:runner'
import { mkdir, remove, stat } from 'rt:io'
import { execPath } from 'rt:process'
import 'rt:systemd'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { connect } from '../src/dbus/bus.js'
import * as sock from '../src/backend/sock.js'
import { BY_NAME } from '../tools/service/catalog/index.js'

const CLI_ENTRY = new URL('../tools/dominux.js', import.meta.url).pathname
const SHIM = new URL('../native/libdominux.so', import.meta.url).pathname
const EXE_MODULES = `${execPath().replace(/\/[^/]*$/, '')}/modules`
const FULL_MODULES = await stat(EXE_MODULES).catch(() => null) === null ? {} : { JSREX_MODULES: EXE_MODULES }
const temp_dir = (label) => `/tmp/dom-session-bus-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async (predicate, timeout_ms = 8000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(25)
  }
  return await predicate()
}

const get_id = async (address) => {
  const bus = await connect({ address, timeout: 2000 })
  if (bus instanceof Error) return bus
  try {
    return await bus.call({
      destination: 'org.freedesktop.DBus',
      path: '/org/freedesktop/DBus',
      interface: 'org.freedesktop.DBus',
      member: 'GetId',
    })
  } finally {
    await bus.close()
  }
}

await test('killing the dbus worker keeps the supervisor listener, the session server and reconnects clients', async () => {
  const root = temp_dir('recovery')
  const roots = {
    scope: 'session',
    session_id: 'recovery',
    runtime: `${root}/run`,
    state: `${root}/state`,
    log: `${root}/log`,
  }
  try {
    await mkdir(root)
    const server = normalize({
      name: 'server',
      scope: 'session',
      kind: 'session',
      fatal: true,
      exec: { binary: '/bin/sleep', args: ['30'] },
      ready: 'immediate',
      restart: 'no',
    })
    const dbus = normalize({
      ...BY_NAME.dbus,
      exec: { builtin: 'dbus' },
      ready: 'notify',
      readyTimeoutSec: 5,
      restart: 'on-failure',
      backoff: { initialMs: 20, factor: 1, maxMs: 20 },
      startLimit: { count: 10, intervalSec: 30 },
      env: {},
    })
    assert.equal(server.ok, true, JSON.stringify(server.errors))
    assert.equal(dbus.ok, true, JSON.stringify(dbus.errors))
    const units = [
      { name: 'server', definition: server.definition },
      { name: 'dbus', definition: dbus.definition, argv: [execPath(), 'run', CLI_ENTRY, 'service', 'exec', 'dbus'] },
    ]
    const plan = build_plan(units, { known: [server.definition, dbus.definition] })
    assert.equal(plan.ok, true, JSON.stringify(plan.errors))
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'recovery',
      base_env: { DOMINUX_SHIM: SHIM, ...FULL_MODULES },
      sweep: false,
      control: false,
      poll_interval_ms: 10,
    })
    try {
      const started = await supervisor.start()
      assert.equal(started.ok, true, JSON.stringify(started) + ' ' + JSON.stringify(supervisor.records()))
      const address = `unix:path=${roots.runtime}/bus`
      const socket_before = await stat(`${roots.runtime}/bus`)
      assert.ok(socket_before !== null)
      const first = await get_id(address)
      assert.ok(Array.isArray(first), first?.message)

      const client = await connect({ address, timeout: 1000, reconnect: { initialMs: 20, factor: 1, maxMs: 40 } })
      assert.ok(!(client instanceof Error), client?.message)
      const named = await client.request_name('org.example.Recovery')
      assert.deepEqual(named, { code: 1 })

      const server_pid = supervisor.records().server.pid
      const first_pid = supervisor.records().dbus.pid
      assert.ok(Number.isInteger(first_pid) && first_pid > 0)
      const killed = await sock.kill_pid(first_pid, 'SIGKILL')
      assert.equal(killed, null, killed?.message)

      const restarted = await until(() => {
        const record = supervisor.records().dbus
        return record.active === 'active' && record.ready === true && record.pid !== first_pid && record.restarts >= 1
      })
      assert.equal(restarted, true, JSON.stringify(supervisor.records()))

      const socket_after = await stat(`${roots.runtime}/bus`)
      assert.equal(socket_after.ino, socket_before.ino, 'the supervisor keeps its listener across worker restart')
      assert.equal(supervisor.records().server.active, 'active')
      assert.equal(supervisor.records().server.pid, server_pid, 'the session server survives a bus crash')

      const reconnected = await until(async () => {
        await client.pump({ timeout: 40 })
        return client.connected && client.reconnect_count >= 1
      }, 5000)
      assert.equal(reconnected, true, JSON.stringify({ connected: client.connected, count: client.reconnect_count }))
      const reply = await client.call({
        destination: 'org.freedesktop.DBus',
        path: '/org/freedesktop/DBus',
        interface: 'org.freedesktop.DBus',
        member: 'GetId',
      })
      assert.ok(Array.isArray(reply), reply?.message)
      const fresh = await get_id(address)
      assert.ok(Array.isArray(fresh), fresh?.message)
      await client.close()
    } finally {
      await supervisor.stop().catch(() => null)
    }
  } finally {
    await remove(root, { recursive: true })
  }
})
