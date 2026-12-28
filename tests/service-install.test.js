import { assert, test } from 'test:runner'
import { readFile, remove } from 'rt:io'
import { BY_NAME } from '../tools/service/catalog/index.js'
import { install_units, uninstall_units } from '../tools/service/install.js'

let serial = 0
const temp_root = () => `/tmp/dominux-svc-install-${Date.now()}-${serial++}`

const fake_runner = (answers = {}) => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    const key = argv.join(' ')
    const answer = Object.entries(answers).find(([pattern]) => key.includes(pattern))?.[1]
    if (answer === undefined) return { success: true, stdout: '', stderr: '' }
    if (answer instanceof Error) return answer
    return { success: answer.success !== false, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' }
  }
  runner.calls = calls
  return runner
}

const exists = (path) => readFile(path, { encoding: 'utf8' }).then(() => true, () => false)

await test('user scope install writes enabled units, target, enables and starts on --now', async () => {
  const root = temp_root()
  const unit_dir = `${root}/user`
  const runner = fake_runner()
  const printed = []
  const code = await install_units({
    definitions: [BY_NAME.dbus, BY_NAME.audio],
    scope: 'user',
    unit_dir,
    root: '/opt/dominux',
    uid: 0,
    run: runner,
    now: true,
    print: (line) => printed.push(line),
  })
  assert.equal(code, 0)
  for (
    const name of [
      'dominux-dbus.service',
      'dominux-dbus.socket',
      'dominux-audio.service',
      'dominux-audio.socket',
      'dominux-session.target',
    ]
  ) {
    assert.equal(await exists(`${unit_dir}/${name}`), true, `${name} written`)
  }
  const dbus = await readFile(`${unit_dir}/dominux-dbus.service`, { encoding: 'utf8' })
  assert.ok(dbus.includes('ExecStart=/opt/dominux/current/bin/dominux service exec dbus'))
  const target = await readFile(`${unit_dir}/dominux-session.target`, { encoding: 'utf8' })
  assert.ok(
    target.includes('Wants=dominux-dbus.service dominux-dbus.socket dominux-audio.service dominux-audio.socket'),
  )
  const daemon = runner.calls.find((argv) => argv.includes('daemon-reload'))
  assert.deepEqual(daemon, ['systemctl', '--user', 'daemon-reload'])
  const enable = runner.calls.find((argv) => argv.includes('enable'))
  assert.deepEqual(enable, [
    'systemctl',
    '--user',
    'enable',
    'dominux-dbus.service',
    'dominux-dbus.socket',
    'dominux-audio.service',
    'dominux-audio.socket',
  ])
  const start = runner.calls.find((argv) => argv.includes('start'))
  assert.deepEqual(start, [
    'systemctl',
    '--user',
    'start',
    'dominux-dbus.service',
    'dominux-dbus.socket',
    'dominux-audio.service',
    'dominux-audio.socket',
  ])
  await remove(root, { recursive: true })
})

await test('--dry-run prints every write and systemctl command without touching disk', async () => {
  const root = temp_root()
  const unit_dir = `${root}/user`
  const runner = fake_runner()
  const printed = []
  const code = await install_units({
    definitions: [BY_NAME.dbus],
    scope: 'user',
    unit_dir,
    dryRun: true,
    now: true,
    run: runner,
    print: (line) => printed.push(line),
  })
  assert.equal(code, 0)
  assert.deepEqual(runner.calls, [])
  assert.equal(await exists(`${unit_dir}/dominux-dbus.service`), false)
  const text = printed.join('\n')
  assert.ok(text.includes(`would: write ${unit_dir}/dominux-dbus.service`))
  assert.ok(text.includes(`would: write ${unit_dir}/dominux-session.target`))
  assert.ok(text.includes('would: systemctl --user daemon-reload'))
  assert.ok(text.includes('would: systemctl --user enable dominux-dbus.service dominux-dbus.socket'))
  assert.ok(text.includes('would: systemctl --user start dominux-dbus.service dominux-dbus.socket'))
})

await test('system scope install writes under a temp system root and routes through systemctl', async () => {
  const root = temp_root()
  const runner = fake_runner()
  const code = await install_units({
    definitions: [BY_NAME['dbus-system'], BY_NAME.bluetooth],
    scope: 'system',
    root,
    prefix: '/opt/dominux',
    run: runner,
  })
  assert.equal(code, 0)
  const bluetooth = await readFile(`${root}/etc/systemd/system/dominux-bluetooth.service`, { encoding: 'utf8' })
  assert.ok(bluetooth.includes('ExecStart=/opt/dominux/current/bin/dominux service exec bluetooth'))
  assert.ok(bluetooth.includes('AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW CAP_NET_BIND_SERVICE'))
  const system_bus = await readFile(`${root}/etc/systemd/system/dominux-dbus-system.socket`, { encoding: 'utf8' })
  assert.ok(system_bus.includes('SocketMode=0666'))
  assert.equal(await exists(`${root}/etc/systemd/system/dominux-session.target`), false)
  assert.ok(runner.calls.some((argv) => argv.join(' ') === 'systemctl daemon-reload'))
  assert.ok(runner.calls.some((argv) => argv.includes('enable') && argv.includes('dominux-bluetooth.service')))
  assert.ok(!runner.calls.some((argv) => argv[0] === 'sudo'))
  await remove(root, { recursive: true })
})

await test('the real system root installs through sudo install and sudo systemctl', async () => {
  const runner = fake_runner()
  const errors = []
  const code = await install_units({
    definitions: [BY_NAME.bluetooth],
    scope: 'system',
    root: '',
    uid: 1000,
    run: runner,
    error: (line) => errors.push(line),
  })
  assert.equal(code, 0, errors.join('\n'))
  const install_call = runner.calls.find((argv) => argv[0] === 'sudo' && argv[1] === 'install')
  assert.ok(install_call !== undefined)
  assert.equal(install_call.at(-1), '/etc/systemd/system/dominux-bluetooth.service')
  assert.ok(runner.calls.some((argv) => argv.join(' ') === 'sudo systemctl daemon-reload'))
  assert.ok(runner.calls.some((argv) => argv[0] === 'sudo' && argv[1] === 'systemctl' && argv.includes('enable')))
})

await test('uninstall disables, removes the rendered unit files and reloads', async () => {
  const root = temp_root()
  const unit_dir = `${root}/user`
  const definitions = [BY_NAME.dbus]
  const install_runner = fake_runner()
  assert.equal(await install_units({ definitions, scope: 'user', unit_dir, uid: 0, run: install_runner }), 0)
  const runner = fake_runner()
  const code = await uninstall_units({ definitions, scope: 'user', unit_dir, uid: 0, run: runner })
  assert.equal(code, 0)
  assert.ok(
    runner.calls.some((argv) =>
      argv.join(' ') === 'systemctl --user disable --now dominux-dbus.service dominux-dbus.socket'
    ),
  )
  assert.equal(await exists(`${unit_dir}/dominux-dbus.service`), false)
  assert.equal(await exists(`${unit_dir}/dominux-dbus.socket`), false)
  assert.equal(await exists(`${unit_dir}/dominux-session.target`), false)
  assert.ok(runner.calls.some((argv) => argv.join(' ') === 'systemctl --user daemon-reload'))
  await remove(root, { recursive: true })
})

await test('a failing systemctl enable returns an error value from install', async () => {
  const root = temp_root()
  const printed = []
  const runner = fake_runner({ enable: { success: false, stderr: 'no unit' } })
  const code = await install_units({
    definitions: [BY_NAME.dbus],
    scope: 'user',
    unit_dir: `${root}/user`,
    uid: 0,
    run: runner,
    error: (line) => printed.push(line),
  })
  assert.equal(code, 1)
  assert.ok(printed.join('\n').includes('systemctl enable failed'))
  await remove(root, { recursive: true })
})
