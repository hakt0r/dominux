import { assert, test } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import {
  connect_control,
  control_request,
  create_control_server,
  dispatch_request,
  error_response,
  MAX_LINE,
  ok_response,
  validate_request,
} from '../src/service/control.js'
import { normalize } from '../src/service/definition.js'
import { build_plan } from '../src/service/plan.js'
import { create_supervisor } from '../src/service/supervisor.js'
import { run as run_subsystem } from '../tools/cli/subsystem.js'
import * as sock from '../src/backend/sock.js'
import { fake_child } from './fixtures/service/helpers.js'

const temp_dir = (label) => `/tmp/dom-control-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const until = async (predicate, timeout_ms = 3000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await sleep(15)
  }
  return await predicate()
}

const capture = async (fn) => {
  const out = []
  const err = []
  const log = console.log
  const error = console.error
  console.log = (...args) => out.push(args.join(' '))
  console.error = (...args) => err.push(args.join(' '))
  try {
    const code = await fn()
    return { code, stdout: out.join('\n'), stderr: err.join('\n') }
  } finally {
    console.log = log
    console.error = error
  }
}

await test('request validation and response framing cover every error code', () => {
  assert.deepEqual(validate_request({ id: 1, op: 'list' }), {
    ok: true,
    request: { id: 1, op: 'list', name: undefined, scope: undefined, lines: 20 },
  })
  assert.equal(validate_request({ op: 'list' }).code, 'invalid-request')
  assert.equal(validate_request({ id: 1, op: 'bogus' }).code, 'unknown-op')
  assert.equal(validate_request({ id: 1, op: 'status' }).code, 'invalid-request')
  assert.equal(validate_request({ id: 1, op: 'list', scope: 'nope' }).code, 'invalid-request')
  assert.equal(validate_request({ id: 1, op: 'log', name: 'dbus', lines: 0 }).code, 'invalid-request')
  assert.deepEqual(ok_response(1, { name: 'dbus' }), { id: 1, ok: true, result: { name: 'dbus' } })
  assert.deepEqual(error_response(2, 'unknown-op', 'nope'), {
    id: 2,
    ok: false,
    error: { code: 'unknown-op', message: 'nope' },
  })
  assert.equal(MAX_LINE, 65536)
})

await test('dispatch maps control results and errors to JSON responses', async () => {
  const record = { name: 'dbus', active: 'active' }
  const control = {
    list: async () => [record],
    status: async (name) => (name === 'dbus' ? record : null),
    start: async (name) => (name === 'bad' ? Object.assign(new Error('nope'), { code: 'failed' }) : record),
    stop: async () => record,
    restart: async () => record,
    reload: async () => ({ reloaded: true }),
    log: async (name, options) => ({ name, lines: [`line-${options.lines}`], text: `line-${options.lines}` }),
  }
  assert.deepEqual(await dispatch_request({ id: 1, op: 'list' }, control), ok_response(1, [record]))
  assert.deepEqual(await dispatch_request({ id: 2, op: 'status', name: 'dbus' }, control), ok_response(2, record))
  assert.equal((await dispatch_request({ id: 3, op: 'status', name: 'ghost' }, control)).error.code, 'unknown-unit')
  assert.equal((await dispatch_request({ id: 4, op: 'start', name: 'bad' }, control)).error.code, 'failed')
  assert.equal((await dispatch_request({ id: 5, op: 'bogus' }, control)).error.code, 'unknown-op')
  assert.equal((await dispatch_request({ id: 6, op: 'status' }, control)).error.code, 'invalid-request')
  assert.deepEqual((await dispatch_request({ id: 7, op: 'log', name: 'dbus', lines: 5 }, control)).result, {
    name: 'dbus',
    lines: ['line-5'],
    text: 'line-5',
  })
  assert.equal((await dispatch_request({ id: 8, op: 'reload' }, {})).error.code, 'not-managable')
})

await test('the control server authenticates peers and serves JSON-lines in order', async () => {
  const root = temp_dir('server')
  try {
    await mkdir(root)
    const path = `${root}/service.sock`
    const order = []
    const control = {
      list: async () => {
        order.push('list')
        return [{ name: 'dbus' }]
      },
      status: async (name) => {
        order.push(`status:${name}`)
        return { name, active: 'active' }
      },
      start: async (name) => {
        await sleep(20)
        order.push(`start:${name}`)
        return { name, active: 'active' }
      },
      stop: async (name) => ({ name, active: 'inactive' }),
      restart: async (name) => ({ name, active: 'active' }),
      reload: async () => ({}),
      log: async (name, options) => ({ name, lines: [`${options.lines}`], text: `${options.lines}` }),
    }
    const server = await create_control_server({ path, control, poll_ms: 5 })
    assert.ok(!(server instanceof Error), String(server))
    assert.equal(await server.start(), null)
    const client = await connect_control(path)
    assert.ok(!(client instanceof Error), String(client))
    const first = await client.request({ id: 10, op: 'status', name: 'dbus' })
    const second = await client.request({ id: 11, op: 'start', name: 'dbus' })
    assert.equal(first.id, 10)
    assert.equal(first.result.active, 'active')
    assert.equal(second.id, 11)
    assert.deepEqual(order, ['status:dbus', 'start:dbus'])
    const bad = await client.request({ id: 12, op: 'status' })
    assert.equal(bad.error.code, 'invalid-request')
    const unknown = await client.request({ id: 13, op: 'nope' })
    assert.equal(unknown.error.code, 'unknown-op')
    await client.close()

    const raw = await sock.connect_unix(path)
    assert.ok(typeof raw === 'number', String(raw))
    const huge = new Uint8Array(MAX_LINE + 16).fill(65)
    await sock.send_all(raw, huge)
    await until(async () => (await sock.poll_ready(raw, sock.POLLIN, 0)) === true)
    const reply = await sock.recv_chunk(raw, 4096)
    assert.ok(!(reply instanceof Error) && reply !== null && reply.eof === false)
    const text = new TextDecoder().decode(reply.bytes)
    assert.ok(text.includes('invalid-request'), text)
    await sock.close(raw)
    await server.stop()
    assert.equal(await sock.connect_unix(path).then((fd) => (fd instanceof Error ? true : false)), true)
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('peer credential mismatch closes without a reply', async () => {
  const root = temp_dir('auth')
  try {
    await mkdir(root)
    const path = `${root}/service.sock`
    const uid = await sock.getuid()
    const server = await create_control_server({
      path,
      control: { list: async () => [] },
      allowed_uid: uid + 1,
      poll_ms: 5,
    })
    assert.ok(!(server instanceof Error), String(server))
    await server.start()
    const client = await connect_control(path, { timeout_ms: 500 })
    assert.ok(!(client instanceof Error), String(client))
    const response = await client.request({ id: 1, op: 'list' })
    assert.ok(response instanceof Error)
    await client.close()
    await server.stop()
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('connect_control reports a missing socket as not-running', async () => {
  const missing = await connect_control(`${temp_dir('missing')}/service.sock`)
  assert.ok(missing instanceof Error)
  assert.equal(missing.code, 'not-running')
  const response = await control_request(`${temp_dir('missing2')}/service.sock`, { id: 1, op: 'list' })
  assert.ok(response instanceof Error)
  assert.equal(response.code, 'not-running')
})

await test('the supervisor control socket serves list/status/start/stop/restart/reload/log', async () => {
  const root = temp_dir('supervisor')
  const roots = {
    scope: 'session',
    session_id: 'ctl',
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
      exec: { binary: 'true' },
      ready: 'immediate',
      restart: 'no',
    })
    assert.equal(normalized.ok, true, JSON.stringify(normalized.errors))
    const plan = build_plan([normalized.definition], { known: [normalized.definition] })
    assert.equal(plan.ok, true, JSON.stringify(plan.errors))
    let counter = 0
    const children = []
    const supervisor = create_supervisor(plan, {
      roots,
      session_id: 'ctl',
      spawn: async () => {
        const child = fake_child(800 + (++counter))
        children.push(child)
        return child
      },
      ensure_dir: async () => {},
      rotate_log: false,
      write_state: async () => {},
      sweep: false,
      bind_sockets: false,
      bind_notify: false,
    })
    const started = await supervisor.start()
    assert.equal(started.ok, true)
    const path = `${roots.runtime}/service.sock`
    const client = await connect_control(path)
    assert.ok(!(client instanceof Error), String(client))
    const listed = await client.list()
    assert.equal(listed.length, 1)
    assert.equal(listed[0].name, 'echo')
    assert.equal((await client.status('echo')).active, 'active')
    assert.equal((await client.status('ghost')).code, 'unknown-unit')
    const stopped = await client.stop('echo')
    assert.equal(stopped.active, 'inactive')
    const restarted = await client.start('echo')
    assert.equal(restarted.active, 'active')
    const again = await client.restart('echo')
    assert.equal(again.active, 'active')
    assert.equal(counter, 3)
    assert.deepEqual(await client.reload(), {})
    await mkdir(roots.log, { recursive: true })
    await writeFile(`${roots.log}/echo.log`, 'one\ntwo\nthree\n')
    const log = await client.log('echo', { lines: 2 })
    assert.equal(log.path, `${roots.log}/echo.log`)
    assert.deepEqual(log.lines, ['two', 'three'])
    assert.equal((await client.log('ghost')).code, 'unknown-unit')
    const cli_deps = {
      runtime: roots.runtime,
      catalog: [normalized.definition],
      context: {
        profile: 'dominux',
        enabled: new Set(['echo']),
        binaries: new Set(),
        paths: new Set(),
        bundle: {},
        sockets: new Set(),
        env: {},
        nested: false,
      },
    }
    const cli_stop = await capture(() => run_subsystem(['stop', 'echo'], {}, cli_deps))
    assert.equal(cli_stop.code, 0)
    assert.ok(cli_stop.stdout.includes('inactive'))
    const cli_start = await capture(() => run_subsystem(['start', 'echo'], {}, cli_deps))
    assert.equal(cli_start.code, 0)
    assert.ok(cli_start.stdout.includes('active'))
    const cli_unknown = await capture(() => run_subsystem(['start', 'ghost'], {}, cli_deps))
    assert.equal(cli_unknown.code, 1)
    assert.ok(cli_unknown.stderr.includes('unknown service unit ghost'))
    await client.close()
    await supervisor.stop()
    assert.ok((await sock.connect_unix(path)) instanceof Error, 'stopping removes the control socket')
  } finally {
    await remove(root, { recursive: true })
  }
})

await test('subsystem CLI routes start/stop/restart/log through control and falls back for logs', async () => {
  const record = { name: 'dbus', active: 'active', sub: 'running', pid: 3, manager: 'session' }
  const calls = []
  const deps = {
    catalog: [{
      name: 'dbus',
      description: 'bus',
      scope: 'session',
      kind: 'daemon',
      exec: { builtin: 'dbus' },
      enabledBy: ['dominux'],
      ready: 'immediate',
    }],
    context: {
      profile: 'dominux',
      enabled: new Set(['dbus']),
      binaries: new Set(),
      paths: new Set(),
      bundle: {},
      sockets: new Set(),
      env: {},
      nested: false,
    },
    state: { units: { dbus: record } },
    control: {
      start: async (name) => {
        calls.push(['start', name])
        return record
      },
      stop: async (name) => {
        calls.push(['stop', name])
        return { ...record, active: 'inactive' }
      },
      restart: async (name) => {
        calls.push(['restart', name])
        return record
      },
      log: async (name, options) => {
        calls.push(['log', name, options.lines])
        return { name, path: '/tmp/x.log', lines: ['hello'], text: 'hello\n' }
      },
    },
  }
  const started = await capture(() => run_subsystem(['start', 'dbus'], {}, deps))
  assert.equal(started.code, 0)
  assert.ok(started.stdout.includes('dbus'))
  const stopped = await capture(() => run_subsystem(['stop', 'dbus'], {}, deps))
  assert.equal(stopped.code, 0)
  const restarted = await capture(() => run_subsystem(['restart', 'dbus'], {}, deps))
  assert.equal(restarted.code, 0)
  const logged = await capture(() => run_subsystem(['log', 'dbus', '-n', '5'], { n: '5' }, deps))
  assert.equal(logged.code, 0)
  assert.equal(logged.stdout, 'hello')
  assert.deepEqual(calls, [['start', 'dbus'], ['stop', 'dbus'], ['restart', 'dbus'], ['log', 'dbus', 5]])

  const failing = await capture(() =>
    run_subsystem(['start', 'dbus'], {}, {
      ...deps,
      control: { start: async () => Object.assign(new Error('boom'), { code: 'failed' }) },
    })
  )
  assert.equal(failing.code, 1)
  assert.ok(failing.stderr.includes('boom'))

  const root = temp_dir('cli')
  try {
    await mkdir(root)
    await writeFile(`${root}/dbus.log`, 'first\nsecond\n')
    const fallback = await capture(() =>
      run_subsystem(['log', 'dbus', '-n', '1'], { n: '1' }, {
        catalog: deps.catalog,
        context: deps.context,
        state: { units: {} },
        log_path: `${root}/dbus.log`,
      })
    )
    assert.equal(fallback.code, 0)
    assert.equal(fallback.stdout, 'second')
    const missing = await capture(() =>
      run_subsystem(['start', 'dbus'], {}, {
        catalog: deps.catalog,
        context: deps.context,
        state: { units: {} },
        runtime: `${root}/nothing`,
      })
    )
    assert.equal(missing.code, 1)
    assert.ok(missing.stderr.includes('no running service supervisor'))
  } finally {
    await remove(root, { recursive: true })
  }
})
