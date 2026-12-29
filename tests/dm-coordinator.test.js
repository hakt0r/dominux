// dm-coordinator — the root DM seat plan, lease fallback, per-seat worker
// spawning and the fresh-cookie per-seat worker lifecycle.

import { assert, test } from 'test:runner'
import {
  coordinator_plan,
  lease_fallback,
  needs_broker,
  run_coordinator,
  seat_worker_argv,
  worker_env,
} from '../tools/dm/coordinator.js'
import { run_fresh_seat, seat_state_record, worker_flags, write_seat_state } from '../tools/dm/worker.js'
import { parse_state } from '../src/seat/state.js'

const roots = { stateDir: '/state', runDir: '/run' }

const separate_config = () => ({
  seats: {
    seat0: {
      display: 1,
      vt: 1,
      cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'] }],
      profile: 'dominux',
    },
    seat1: {
      display: 2,
      vt: 2,
      vtMode: 'seat',
      cards: [{ path: '/dev/dri/card1', connectors: ['HDMI-A-1'] }],
      profile: 'minimal',
    },
  },
})

const shared_config = () => ({
  seats: {
    seat0: {
      display: 1,
      vt: 1,
      cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'], shared: true }],
      lease: true,
      profile: 'dominux',
    },
    seat1: {
      display: 2,
      vt: 2,
      vtMode: 'seat',
      cards: [{ path: '/dev/dri/card0', connectors: ['HDMI-A-1'], shared: true }],
      lease: true,
      profile: 'minimal',
    },
  },
})

const memory_io = () => {
  const files = new Map()
  return {
    files,
    io: {
      mkdir: async () => {},
      write: async (path, text) => {
        files.set(path, text)
      },
      rename: async (from, to) => {
        files.set(to, files.get(from))
        files.delete(from)
      },
      remove: async (path) => {
        files.delete(path)
      },
      suffix: 'test',
    },
  }
}

await test('separate cards do not need the lease broker; shared cards do', async () => {
  const separate = await coordinator_plan({ config: separate_config(), probe: {}, roots })
  assert.ok(separate.ok)
  assert.equal(separate.plans.length, 2)
  assert.equal(separate.brokerNeeded, false)
  assert.deepEqual(separate.plans.map((plan) => plan.paths.displayFile), [
    '/run/seats/seat0/display.json',
    '/run/seats/seat1/display.json',
  ])

  const shared = await coordinator_plan({ config: shared_config(), probe: {}, roots })
  assert.ok(shared.ok)
  assert.equal(shared.brokerNeeded, true)
  assert.equal(needs_broker(shared.plans), true)
})

await test('lease fallback keeps one active handover seat per shared card', async () => {
  const shared = await coordinator_plan({ config: shared_config(), probe: {}, roots, leaseAvailable: false })
  assert.ok(shared.ok)
  assert.equal(shared.plans.length, 1)
  assert.equal(shared.plans[0].id, 'seat0')
  assert.equal(shared.plans[0].vtMode, 'handover')
  assert.equal(shared.plans[0].leaseFallback, true)
  assert.equal(shared.plans[0].server.env.DOMINUX_VT_MODE, 'handover')
  assert.equal(shared.plans[0].server.env.DOMINUX_SEAT_LEASE, undefined)
  assert.equal(shared.plans[0].leaseRequired, false)
  assert.deepEqual(shared.deferred, [{
    seat: 'seat1',
    card: '/dev/dri/card0',
    reason: 'lease unavailable for shared card',
  }])
  const direct = lease_fallback(shared.plans, { leaseAvailable: false })
  assert.equal(direct.plans.length, 1)
})

await test('per-seat worker argv carries seat, display, VT, VT mode and profile', async () => {
  const planned = await coordinator_plan({ config: separate_config(), probe: {}, roots })
  const seat1 = planned.plans.find((plan) => plan.id === 'seat1')
  const argv = seat_worker_argv(['dominux'], seat1)
  assert.deepEqual(argv, [
    'dominux',
    'dm',
    'greeter',
    '--seat',
    'seat1',
    '--display',
    ':2',
    '--vt',
    '2',
    '--vt-mode',
    'seat',
    '--session',
    'minimal',
    '--fresh',
    '--no-auto-activate',
  ])
  const env = worker_env(seat1)
  assert.equal(env.DOMINUX_SEAT, 'seat1')
  assert.equal(env.XDG_SEAT, 'seat1')
  assert.equal(env.XDG_VTNR, '2')
  assert.equal(env.DOMINUX_VT_MODE, 'seat')
  assert.equal(env.DOMINUX_SEAT_CARDS, '/dev/dri/card1')
  assert.equal(env.DOMINUX_SEAT_OUTPUTS, 'HDMI-A-1')
  assert.equal(env.DOMINUX_DISPLAY, '/run/seats/seat1/display.json')
  assert.equal(
    worker_flags({ ...seat1, id: 'seat1', display: 2, vt: 2, vtMode: 'seat', profile: 'minimal' }).fresh,
    true,
  )
})

await test('the coordinator starts the hosted broker and spawns one worker per seat', async () => {
  const spawned = []
  const brokerOptions = []
  const broker = {
    stopped: false,
    stop: async () => {
      broker.stopped = true
    },
  }
  const code = await run_coordinator({}, {
    loaded: { ok: true, config: shared_config() },
    probe: {},
    prefix: ['dominux'],
    start_broker: async (options) => {
      brokerOptions.push(options)
      return broker
    },
    spawn: async ({ argv, env, plan, live }) => {
      spawned.push({ argv, env, planId: plan.id, live })
      return { status: Promise.resolve({ code: 0 }), pid: 900 + spawned.length }
    },
  })
  assert.equal(code, 0)
  assert.equal(brokerOptions.length, 1)
  assert.ok(brokerOptions[0].seats.seats.seat0)
  assert.equal(broker.stopped, true)
  assert.deepEqual(spawned.map((entry) => entry.planId), ['seat0', 'seat1'])
  assert.ok(spawned[0].argv.includes('--fresh'))
  assert.equal(spawned[1].env.DOMINUX_SEAT, 'seat1')
  assert.equal(spawned[1].env.DOMINUX_SEAT_OUTPUTS, 'HDMI-A-1')
})

await test('the coordinator degrades to handover when the broker is unavailable', async () => {
  const spawned = []
  const code = await run_coordinator({}, {
    loaded: { ok: true, config: shared_config() },
    probe: {},
    prefix: ['dominux'],
    start_broker: async () => new Error('no lease support'),
    spawn: async ({ argv, plan }) => {
      spawned.push({ argv, planId: plan.id })
      return { status: Promise.resolve({ code: 0 }) }
    },
  })
  assert.equal(code, 0)
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].planId, 'seat0')
  assert.ok(spawned[0].argv.includes('--vt-mode'))
  const mode = spawned[0].argv[spawned[0].argv.indexOf('--vt-mode') + 1]
  assert.equal(mode, 'handover')
})

await test('dry-run prints the broker and worker commands without spawning', async () => {
  const lines = []
  const original = console.log
  console.log = (line) => lines.push(line)
  let spawned = 0
  let started = 0
  try {
    const code = await run_coordinator({ dryRun: true }, {
      loaded: { ok: true, config: shared_config() },
      probe: {},
      prefix: ['dominux'],
      start_broker: async () => {
        started += 1
        return null
      },
      spawn: async () => {
        spawned += 1
        return { status: Promise.resolve({ code: 0 }) }
      },
    })
    assert.equal(code, 0)
  } finally {
    console.log = original
  }
  assert.equal(spawned, 0)
  assert.equal(started, 0)
  assert.ok(lines.some((line) => line.includes('seatd.sock')))
  assert.ok(lines.some((line) => line.includes('--seat seat0')))
  assert.ok(lines.some((line) => line.includes('--seat seat1')))
})

await test('the fresh per-seat worker starts a fresh greeter cookie and server per login', async () => {
  const memory = memory_io()
  const actions = [
    { action: 'login', user: 'alice', session: 'bare' },
    { action: 'poweroff' },
  ]
  const starts = []
  const stops = []
  const cookies = []
  const logins = []
  const sessions = []
  const cleanups = []
  const systemctl = []
  let cookieCount = 0
  let loginCount = 0
  const io = {
    read_state: async () => ({}),
    mode: async () => 'graphical',
    cookie: async (options) => {
      cookieCount += 1
      const path = `${options.root}/${options.stem}-g${cookieCount}`
      cookies.push({ ...options, path })
      return path
    },
    start_server: async (args) => {
      const server = { pid: 500 + starts.length, status: Promise.resolve({ code: 0 }) }
      starts.push({ ...args, pid: server.pid })
      return server
    },
    stop_server: async ({ server }) => {
      stops.push(server.pid)
    },
    ask: async (args) => {
      return actions.shift()
    },
    account: async (action) => ({ name: action.user, uid: 1000, gid: 1000, home: '/home/alice', shell: '/bin/sh' }),
    login_cookies: async ({ seat, display }) => {
      loginCount += 1
      const nonce = `l${loginCount}`
      const root = `${seat.authDir}/root-${nonce}`
      const user = `${seat.authDir}/user-${nonce}`
      logins.push({ seat: seat.id, display, root, user })
      return { root, user }
    },
    cleanup_cookies: async ({ cookies: removed }) => {
      cleanups.push([removed.root, removed.user])
    },
    run_session: async (args) => {
      sessions.push(args)
      return { code: 0, signal: null }
    },
    prepare_seat: async () => {},
    systemctl: async (argv) => systemctl.push(argv),
    tui: async () => 7,
    prefix: async () => ['dominux'],
    watch: () => {},
    state_io: memory.io,
  }
  const code = await run_fresh_seat({
    seat: 'seat1',
    display: ':2',
    vt: '2',
    vtMode: 'seat',
    session: 'minimal',
  }, io)
  assert.equal(code, 0)
  assert.equal(cookies.length, 2, 'two greeter cycles get fresh cookies')
  assert.equal(cookies[0].root, '/run/dominux/seats/seat1/auth')
  assert.equal(cookies[0].seat, 'seat1')
  assert.notEqual(cookies[0].path, cookies[1].path)
  assert.equal(logins.length, 1)
  assert.equal(logins[0].root, '/run/dominux/seats/seat1/auth/root-l1')
  assert.equal(logins[0].user, '/run/dominux/seats/seat1/auth/user-l1')
  assert.equal(starts.length, 3, 'greeter, fresh user server, next greeter')
  assert.equal(starts[0].cookie, cookies[0].path)
  assert.equal(starts[1].cookie, logins[0].root, 'the user server uses the root-owned login cookie')
  assert.equal(starts[2].cookie, cookies[1].path)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].cookie, logins[0].user)
  assert.equal(sessions[0].seat.id, 'seat1')
  assert.equal(sessions[0].profile, 'bare')
  assert.deepEqual(cleanups, [[logins[0].root, logins[0].user]])
  assert.deepEqual(systemctl, [['poweroff']])
  assert.deepEqual(stops, [500, 501, 502])

  assert.ok(memory.files.has('/run/dominux/seats/seat1.json'))
  const parsed = parse_state(memory.files.get('/run/dominux/seats/seat1.json'))
  assert.ok(parsed.ok, parsed.errors?.join('; '))
  assert.equal(parsed.record.seat, 'seat1')
  assert.equal(parsed.record.display, 2)
  assert.equal(parsed.record.vt, 2)
  assert.equal(parsed.record.vtMode, 'seat')
  assert.equal(parsed.record.sessionId, 'minimal-seat1-2')
  assert.equal(parsed.record.authDir, undefined)
  assert.equal(parsed.record.displayFile, '/run/dominux/seats/seat1/display.json')
  assert.equal(parsed.record.log, '/run/dominux/seats/seat1/dm-server.log')
  assert.equal(parsed.record.state, 'stopped')
})

await test('worker state records include per-seat paths and server pid updates', async () => {
  const memory = memory_io()
  const seat = {
    id: 'seat1',
    display: 2,
    vt: 2,
    vtMode: 'seat',
    profile: 'minimal',
    sessionId: 'minimal-seat1-2',
    displayFile: '/run/dominux/seats/seat1/display.json',
    log: '/run/dominux/seats/seat1/dm-server.log',
    stateFile: '/run/dominux/seats/seat1.json',
  }
  const record = seat_state_record(seat, 'greeter', {
    dmPid: 12,
    serverPid: 13,
    cookieRoot: '/run/dominux/seats/seat1/auth/root-a',
  })
  assert.equal(record.seat, 'seat1')
  assert.equal(record.state, 'greeter')
  assert.equal(record.serverPid, 13)
  const written = await write_seat_state(seat, 'session', { serverPid: 14 }, { state_io: memory.io })
  assert.ok(written.ok)
  assert.equal(JSON.parse(memory.files.get(seat.stateFile)).state, 'session')
  assert.equal(JSON.parse(memory.files.get(seat.stateFile)).serverPid, 14)
})
