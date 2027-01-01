import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat } from 'rt:io'
import { execPath } from 'rt:process'
import 'rt:systemd'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { connect_control } from '../src/service/control.js'
import { supervisor_for } from '../tools/session/supervisor.js'
import * as sock from '../src/backend/sock.js'
import { is_socket_stat } from '../src/service/activation.js'

const WORKER = new URL('./fixtures/service/activation-worker.js', import.meta.url).pathname
const SHIM = new URL('../native/libdominux.so', import.meta.url).pathname
const EXE_MODULES = `${execPath().replace(/\/[^/]*$/, '')}/modules`
const FULL_MODULES = await stat(EXE_MODULES).catch(() => null) === null ? {} : { JSREX_MODULES: EXE_MODULES }
const temp_dir = (label) => `/tmp/dom-sess-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async (predicate, timeout_ms = 6000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(25)
  }
  return await predicate()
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
    } else await sleep(10)
  }
  await sock.close(client)
  assert.equal(received, 'ping')
}

await test('the session supervisor hands activation fds to builtin workers and serves the control socket', async () => {
  const root = temp_dir('session')
  const roots = {
    scope: 'session',
    session_id: 'dominux-1',
    runtime: `${root}/run`,
    state: `${root}/state`,
    log: `${root}/log`,
  }
  try {
    await mkdir(root)
    const normalized = normalize({
      name: 'echo',
      scope: 'session',
      kind: 'daemon',
      exec: { binary: '/bin/true' },
      sockets: [{ name: 'echo', path: 'echo.sock', mode: 0o600, activation: 'eager' }],
      ready: 'notify',
      restart: 'no',
      readyTimeoutSec: 5,
      health: { kind: 'socket', path: 'echo.sock' },
    })
    assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
    const definition = normalized.definition
    const unit = { name: 'echo', definition, argv: [execPath(), 'run', WORKER] }
    const plan = build_plan([unit], { known: [definition] })
    assert.equal(plan.ok, true, JSON.stringify(plan.errors))
    const prepared = {
      profile: { name: 'dominux' },
      display: 1,
      shim_path: SHIM,
      services: { plan, units: plan.units, rows: [{ name: 'echo', definition, manager: 'session' }] },
    }
    const supervisor = supervisor_for({
      prepared,
      child_env: { set: { ...FULL_MODULES }, unset: ['WAYLAND_DISPLAY'] },
      wm_env: { set: {}, unset: [] },
      bar_env: { set: {}, unset: [] },
      server_child: null,
      sweep: false,
      roots,
      manager: false,
      control_path: `${roots.runtime}/service.sock`,
      probe_interval_ms: 10,
    })
    const events = []
    supervisor.subscribe((event) => events.push(event))
    try {
      const started = await supervisor.start()
      assert.equal(
        started.ok,
        true,
        JSON.stringify(started) + ' ' + await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => ''),
      )
      const record = supervisor.records().echo
      assert.equal(record.active, 'active')
      assert.equal(record.healthy, true)
      assert.ok(events.some((event) => event.type === 'state' && event.name === 'echo' && event.new === 'active'))
      const socket_path = `${roots.runtime}/echo.sock`
      assert.equal(is_socket_stat(await stat(socket_path)), true)
      const logged = await until(async () => {
        const text = await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => '')
        return text.includes('fixture-activation source=dominux fd=3') && text.includes('fixture-ready')
      })
      assert.equal(logged, true, await readFile(`${roots.log}/echo.log`, { encoding: 'utf8' }).catch(() => ''))
      await echo_roundtrip(socket_path)

      const client = await connect_control(`${roots.runtime}/service.sock`)
      assert.ok(!(client instanceof Error), String(client))
      const listed = await client.list()
      assert.equal(listed.length, 1)
      assert.equal(listed[0].name, 'echo')
      assert.equal((await client.status('echo')).active, 'active')
      await client.close()
    } finally {
      await supervisor.stop().catch(() => null)
    }
    assert.equal(supervisor.records().echo.active, 'inactive')
    assert.equal(await stat(`${roots.runtime}/echo.sock`).catch(() => null), null)
    assert.equal(await stat(`${roots.runtime}/service.sock`).catch(() => null), null)
  } finally {
    await remove(root, { recursive: true })
  }
})
