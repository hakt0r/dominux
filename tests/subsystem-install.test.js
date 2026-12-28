import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { list_rows, run, status_entries } from '../tools/cli/subsystem.js'

const CATALOG = Object.freeze([
  {
    name: 'dbus',
    description: 'bus',
    scope: 'session',
    kind: 'daemon',
    exec: { builtin: 'dbus' },
    provides: ['dbus'],
    sockets: [{ name: 'bus', path: 'bus' }],
    enabledBy: ['dominux'],
    ready: 'immediate',
  },
  {
    name: 'audio',
    description: 'sound',
    scope: 'session',
    kind: 'daemon',
    exec: { builtin: 'audio' },
    provides: ['pulse'],
    wants: ['dbus'],
    after: ['dbus'],
    sockets: [{ name: 'pulse', path: 'pulse/native' }],
    enabledBy: ['dominux'],
    ready: 'immediate',
  },
  {
    name: 'mesh',
    description: 'mesh',
    scope: 'user',
    kind: 'daemon',
    exec: { builtin: 'mesh' },
    enabledBy: [],
    ready: 'immediate',
  },
  {
    name: 'bluetooth',
    description: 'bt',
    scope: 'system',
    kind: 'daemon',
    exec: { builtin: 'bluetooth' },
    user: 'root',
    capabilities: ['CAP_NET_RAW'],
    enabledBy: [],
    ready: 'immediate',
  },
])

const CONTEXT = Object.freeze({
  profile: 'dominux',
  enabled: new Set(['dbus', 'audio']),
  binaries: new Set(),
  paths: new Set(),
  bundle: {},
  sockets: new Set(),
  env: {},
  nested: false,
})

const capture = async (fn) => {
  const original_log = console.log
  const original_error = console.error
  const stdout = []
  const stderr = []
  console.log = (...args) => stdout.push(args.join(' '))
  console.error = (...args) => stderr.push(args.join(' '))
  try {
    const code = await fn()
    return { code, stdout, stderr }
  } finally {
    console.log = original_log
    console.error = original_error
  }
}

let serial = 0
const temp_dir = () => `/tmp/dominux-subsystem-install-${Date.now()}-${serial++}`
const fake_runner = () => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    return { success: true, stdout: '', stderr: '' }
  }
  runner.calls = calls
  return runner
}

const deps = (extra = {}) => ({
  catalog: CATALOG,
  context: CONTEXT,
  state: { units: {} },
  ...extra,
})

await test('enable and disable write services.json choices without systemd', async () => {
  const root = temp_dir()
  await mkdir(root)
  const config_path = `${root}/services.json`
  const enabled = await capture(() => run(['enable', 'mesh'], {}, deps({ config_path })))
  assert.equal(enabled.code, 0, enabled.stderr.join('\n'))
  const config = JSON.parse(await readFile(config_path, { encoding: 'utf8' }))
  assert.equal(config.services.mesh, 'builtin')
  const disabled = await capture(() => run(['disable', 'mesh'], {}, deps({ config_path })))
  assert.equal(disabled.code, 0, disabled.stderr.join('\n'))
  const after = JSON.parse(await readFile(config_path, { encoding: 'utf8' }))
  assert.equal(after.services.mesh, 'off')
  const unknown = await capture(() => run(['enable', 'ghost'], {}, deps({ config_path })))
  assert.equal(unknown.code, 1)
  assert.ok(unknown.stderr.join('\n').includes('unknown service unit ghost'))
  await remove(root, { recursive: true })
})

await test('enable and disable also call systemctl when systemd owns the unit', async () => {
  const root = temp_dir()
  await mkdir(root)
  const config_path = `${root}/services.json`
  const runner = fake_runner()
  const context = {
    ...CONTEXT,
    systemd_reachable: true,
    systemd_units: new Set(['dominux-audio.service']),
    systemd_enabled: new Set(['dominux-audio.service']),
  }
  const enabled = await capture(() => run(['enable', 'audio'], {}, deps({ config_path, context, run: runner })))
  assert.equal(enabled.code, 0, enabled.stderr.join('\n'))
  assert.ok(runner.calls.some((argv) => argv.join(' ') === 'systemctl --user enable dominux-audio.service'))
  const disabled = await capture(() => run(['disable', 'audio'], {}, deps({ config_path, context, run: runner })))
  assert.equal(disabled.code, 0, disabled.stderr.join('\n'))
  assert.ok(runner.calls.some((argv) => argv.join(' ') === 'systemctl --user disable dominux-audio.service'))
  await remove(root, { recursive: true })
})

await test('--scope=system routes system services through the system manager', async () => {
  const root = temp_dir()
  await mkdir(root)
  const config_path = `${root}/services.json`
  const runner = fake_runner()
  const result = await capture(() =>
    run(
      ['enable', 'bluetooth'],
      { scope: 'system' },
      deps({
        config_path,
        run: runner,
        root: `${root}/sys`,
        uid: 1000,
      }),
    )
  )
  assert.equal(result.code, 0, result.stderr.join('\n'))
  assert.ok(runner.calls.some((argv) => argv.join(' ') === 'systemctl enable dominux-bluetooth.service'))
  const config = JSON.parse(await readFile(config_path, { encoding: 'utf8' }))
  assert.equal(config.services.bluetooth, 'builtin')
  await remove(root, { recursive: true })
})

await test('install and uninstall write and remove enabled user units', async () => {
  const root = temp_dir()
  await mkdir(root)
  const unit_dir = `${root}/units`
  const runner = fake_runner()
  const result = await capture(() =>
    run(['install'], { scope: 'user', unit_dir, uid: 0 }, deps({ run: runner, root: '/opt/dominux' }))
  )
  assert.equal(result.code, 0, result.stderr.join('\n'))
  const dbus = await readFile(`${unit_dir}/dominux-dbus.service`, { encoding: 'utf8' })
  assert.ok(dbus.includes('ExecStart=/opt/dominux/current/bin/dominux service exec dbus'))
  const target = await readFile(`${unit_dir}/dominux-session.target`, { encoding: 'utf8' })
  assert.ok(target.includes('dominux-audio.socket'))
  const removed = await capture(() =>
    run(['uninstall'], { scope: 'user', unit_dir, uid: 0 }, deps({ run: runner, root: '/opt/dominux' }))
  )
  assert.equal(removed.code, 0, removed.stderr.join('\n'))
  assert.equal(
    await readFile(`${unit_dir}/dominux-dbus.service`, { encoding: 'utf8' }).then(() => true, () => false),
    false,
  )
  await remove(root, { recursive: true })
})

await test('list and status expose the delegated manager and resolved mode', async () => {
  const context = {
    ...CONTEXT,
    systemd_reachable: true,
    systemd_units: new Set(['dominux-audio.service']),
    systemd_enabled: new Set(['dominux-audio.service']),
  }
  const rows = list_rows(deps({ context }))
  const audio = rows.find((row) => row.name === 'audio')
  assert.equal(audio.mode, 'builtin')
  assert.equal(audio.manager, 'systemd')
  const status = await status_entries(['audio'], deps({ context }))
  assert.equal(status.records[0].mode, 'builtin')
  assert.equal(status.records[0].manager, 'systemd')
})
