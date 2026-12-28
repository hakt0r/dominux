import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { run, seat_config, seat_list, seat_plan, seat_status } from '../tools/cli/seat.js'
import { serialize_state } from '../src/seat/state.js'

let counter = 0
const roots = []

const temp_root = async () => {
  const root = `/tmp/dominux-seat-cli-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const config = () => ({
  seats: {
    seat0: {
      cards: [{ path: '/dev/dri/card0', connectors: ['DP-1'], shared: false }],
      inputs: { seat: 'seat0', paths: ['/dev/input/event0'], names: [] },
      profile: 'dominux',
    },
    seat1: {
      cards: [{ path: '/dev/dri/card1', connectors: ['HDMI-A-1'], shared: false }],
      inputs: { seat: 'seat1', paths: ['/dev/input/event1'], names: [] },
      profile: 'minimal',
    },
  },
})

const state_record = (overrides = {}) => ({
  seat: 'seat1',
  sessionId: 'minimal-seat1-2',
  display: 2,
  vt: 2,
  vtMode: 'seat',
  state: 'session',
  dmPid: 1200,
  serverPid: 1210,
  serverUid: 1000,
  cookieRoot: '/run/dominux/seats/seat1/auth/root-a',
  cookieUser: '/run/dominux/seats/seat1/auth/user-a',
  displayFile: '/run/dominux/seats/seat1/display.json',
  log: '/run/dominux/seats/seat1/dm-server.log',
  lease: null,
  ...overrides,
})

const fixture = async () => {
  const root = await temp_root()
  const config_path = `${root}/seats.json`
  const runDir = `${root}/run`
  const lockDir = `${root}/tmp`
  const socketDir = `${root}/tmp/.X11-unix`
  await mkdir(`${runDir}/seats`)
  await mkdir(lockDir)
  await mkdir(socketDir)
  await writeFile(config_path, `${JSON.stringify(config())}\n`)
  await writeFile(`${runDir}/seats/seat1.json`, serialize_state(state_record()).text)
  return { root, config_path, runDir, lockDir, socketDir }
}

const invoke = async (argv, flags = {}, options = {}) => {
  const out = []
  const err = []
  const code = await run(argv, flags, { out: (line) => out.push(line), err: (line) => err.push(line), ...options })
  return { code, out, err }
}

await test('config reads the seat file, reports defaults and validates errors as values', async () => {
  const root = await temp_root()
  const path = `${root}/seats.json`
  await writeFile(path, `${JSON.stringify(config())}\n`)

  const loaded = await seat_config({ path })
  assert.ok(loaded.ok)
  assert.equal(loaded.defaulted, false)
  assert.equal(loaded.config.seats.seat1.profile, 'minimal')

  const missing = await seat_config({ path: `${root}/missing.json` })
  assert.ok(missing.ok)
  assert.equal(missing.defaulted, true)
  assert.deepEqual(Object.keys(missing.config.seats), ['seat0'])

  const human = await invoke(['config'], {}, { config_path: path })
  assert.equal(human.code, 0)
  assert.ok(human.out[0].includes(path))
  assert.ok(human.out.some((line) => line.includes('seat seat1') && line.includes('profile=minimal')))

  const json = await invoke(['config', '--json'], {}, { config_path: path })
  assert.equal(json.code, 0)
  const parsed = JSON.parse(json.out[0])
  assert.equal(parsed.ok, true)
  assert.equal(parsed.config.seats.seat0.profile, 'dominux')

  const broken = `${root}/broken.json`
  await writeFile(broken, '{bad')
  const bad = await invoke(['config'], {}, { config_path: broken })
  assert.equal(bad.code, 1)
  assert.ok(bad.err[0].includes('invalid seats JSON'))
  await cleanup()
})

await test('list and status merge configured seats with runtime records', async () => {
  const fixture_root = await fixture()
  const options = { config_path: fixture_root.config_path, runDir: fixture_root.runDir }

  const listed = await seat_list({ path: fixture_root.config_path, runDir: fixture_root.runDir })
  assert.ok(listed.ok)
  assert.deepEqual(listed.seats.map((row) => row.seat), ['seat0', 'seat1'])
  const seat1 = listed.seats.find((row) => row.seat === 'seat1')
  assert.equal(seat1.state.state, 'session')
  assert.equal(seat1.state.display, 2)
  assert.equal(seat1.connectors[0].name, 'HDMI-A-1')

  const human = await invoke(['list'], {}, options)
  assert.equal(human.code, 0)
  assert.ok(human.out.some((line) => line.includes('seat seat1') && line.includes('state=session')))
  assert.ok(human.out.some((line) => line.includes('seat seat0') && line.includes('state=none')))

  const json = await invoke(['list', '--json'], {}, options)
  assert.equal(JSON.parse(json.out[0]).seats.length, 2)

  const status = await seat_status({ runDir: fixture_root.runDir })
  assert.ok(status.ok)
  assert.equal(status.states.length, 1)
  assert.equal(status.states[0].seat, 'seat1')

  const filtered = await invoke(['status', 'seat1', '--json'], {}, options)
  assert.equal(filtered.code, 0)
  assert.equal(JSON.parse(filtered.out[0]).states[0].state, 'session')

  const by_flag = await invoke(['status', '--seat', 'seat1'], {}, options)
  assert.equal(by_flag.code, 0)
  assert.ok(by_flag.out[0].includes('state=session'))

  const missing = await invoke(['status', 'seat9'], {}, options)
  assert.equal(missing.code, 1)
  assert.ok(missing.err[0].includes('no runtime state for seat seat9'))
  await cleanup()
})

await test('plan uses the probe context to avoid locked and running displays and VTs', async () => {
  const fixture_root = await fixture()
  await writeFile(`${fixture_root.lockDir}/.X3-lock`, '999999\n')
  await writeFile(`${fixture_root.socketDir}/X5`, '')

  const planned = await seat_plan({
    path: fixture_root.config_path,
    runDir: fixture_root.runDir,
    lockDir: fixture_root.lockDir,
    socketDir: fixture_root.socketDir,
  })
  assert.ok(planned.ok)
  const by_id = Object.fromEntries(planned.plans.map((plan) => [plan.id, plan]))
  assert.equal(by_id.seat0.display, 1)
  assert.equal(by_id.seat0.vt, 1)
  assert.equal(by_id.seat1.display, 4)
  assert.equal(by_id.seat1.vt, 3)
  assert.equal(by_id.seat0.server.env.DOMINUX_SEAT_CARDS, '/dev/dri/card0')
  assert.equal(by_id.seat0.server.env.DOMINUX_SEAT_OUTPUTS, 'DP-1')
  assert.equal(by_id.seat1.session.env.DOMINUX_RUNTIME_DIR, '/var/lib/dominux/runtime/minimal-seat1-4')
  assert.equal(by_id.seat1.paths.displayFile, `${fixture_root.runDir}/seats/seat1/display.json`)

  const human = await invoke(['plan'], {}, {
    config_path: fixture_root.config_path,
    runDir: fixture_root.runDir,
    lockDir: fixture_root.lockDir,
    socketDir: fixture_root.socketDir,
  })
  assert.equal(human.code, 0)
  assert.ok(human.out.some((line) => line.startsWith('seat seat1') && line.includes('display=:4')))
  assert.ok(human.out.some((line) => line.includes('server:')))
  assert.ok(human.out.some((line) => line.includes('auth:')))

  await writeFile(
    `${fixture_root.config_path}`,
    JSON.stringify({
      seats: { seat0: { display: 2, vt: 2, cards: [] } },
    }),
  )
  const conflict = await invoke(['plan'], {}, {
    config_path: fixture_root.config_path,
    runDir: fixture_root.runDir,
    lockDir: fixture_root.lockDir,
    socketDir: fixture_root.socketDir,
  })
  assert.equal(conflict.code, 1)
  assert.ok(conflict.err.some((line) => line.includes('display :2') || line.includes('vt 2')))
  await cleanup()
})

await test('help, unknown verbs and unreadable state fail cleanly', async () => {
  const help = await invoke(['--help'])
  assert.equal(help.code, 0)
  assert.ok(help.out[0].includes('dominux seat list|plan|status|config'))

  const unknown = await invoke(['wat'])
  assert.equal(unknown.code, 2)
  assert.ok(unknown.err[0].includes('unknown seat verb wat'))

  const root = await temp_root()
  await mkdir(`${root}/run/seats`)
  await writeFile(`${root}/run/seats/seat0.json`, '{bad')
  const status = await invoke(['status'], {}, { runDir: `${root}/run` })
  assert.equal(status.code, 1)
  assert.ok(status.err[0].includes('invalid JSON'))
  await cleanup()
})
