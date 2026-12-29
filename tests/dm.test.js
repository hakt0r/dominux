// dm — the display-manager unit, saved state, switch plans and /etc/passwd parsing.

import { assert, test } from 'test:runner'
import { readFile, remove } from 'rt:io'
import { find_user, human_users, parse_passwd } from '../tools/dm/users.js'
import {
  current_display_manager,
  disable,
  DM_ALIAS,
  dm_paths,
  DM_UNIT,
  enable,
  enable_plan,
  install,
  KNOWN_DMS,
  normalize_state,
  read_state,
  render_dm_unit,
  render_state,
  resolve_previous,
  restore_plan,
  root_of,
  state_path,
  unit_name,
} from '../tools/dm/manager.js'

const PASSWD = [
  'root:x:0:0:root:/root:/bin/bash',
  'sync:x:4:65534:sync:/bin:/bin/sync',
  'systemuser:x:999:999:System User:/home/system:/bin/bash',
  'alice:x:1000:1000:Alice:/home/alice:/bin/bash',
  'gdm:x:120:120:Gnome Display Manager:/var/lib/gdm:/usr/sbin/nologin',
  'svc:x:1001:1001:Service:/srv:/bin/false',
  'mallory:x:1002:1002:Mallory:/home/mallory:',
  '',
].join('\n')

let counter = 0
const temp_root = () => `/tmp/dominux-dm-${Date.now()}-${counter++}`
const the_error = (error) => error

const fake_runner = (answers = {}) => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    const answer = answers[argv.join(' ')]
    if (answer === undefined) return { success: true, stdout: '', stderr: '' }
    if (answer instanceof Error) return answer
    return { success: answer.success !== false, stdout: answer.stdout ?? '', stderr: answer.stderr ?? '' }
  }
  runner.calls = calls
  return runner
}

const resolves_to = (alias, target) => ({
  [`readlink -f ${alias}`]: { stdout: `${target}\n` },
  [`test -e ${target}`]: { success: true },
  [`systemctl is-enabled ${unit_name(target)}`]: { stdout: 'enabled\n' },
  'systemctl get-default': { stdout: 'graphical.target\n' },
})

await test('parse_passwd reads the seven fields it needs', () => {
  const users = parse_passwd(PASSWD)
  assert.equal(users.find((user) => user.name === 'alice').uid, 1000)
  assert.equal(users.find((user) => user.name === 'alice').gid, 1000)
  assert.equal(users.find((user) => user.name === 'alice').home, '/home/alice')
  assert.equal(users.find((user) => user.name === 'alice').shell, '/bin/bash')
})

await test('find_user returns the account and null for an unknown name', () => {
  assert.equal(find_user(PASSWD, 'alice').uid, 1000)
  assert.equal(find_user(PASSWD, 'alice').gid, 1000)
  assert.equal(find_user(PASSWD, 'alice').home, '/home/alice')
  assert.equal(find_user(PASSWD, 'nobody'), null)
})

await test('human_users excludes root, system accounts and system shells like /bin/sync', () => {
  const names = human_users(PASSWD).map((user) => user.name)
  assert.deepEqual(names, ['alice'])
  assert.equal(names.includes('sync'), false)
  assert.equal(names.includes('systemuser'), false)
  assert.equal(human_users(PASSWD)[0].gid, 1000)
})

await test('the display-manager unit runs the greeter on tty1', () => {
  const unit = render_dm_unit('/opt/dominux/current')
  assert.ok(unit.includes('ExecStart=/opt/dominux/current/bin/dominux dm greeter'))
  assert.ok(unit.includes('TTYPath=/dev/tty1'))
  assert.ok(unit.includes('TTYReset=yes'))
  assert.ok(unit.includes('StandardInput=tty'))
  assert.ok(unit.includes('WantedBy=graphical.target'))
  assert.ok(unit.includes('Alias=display-manager.service'))
  assert.ok(unit.includes('Conflicts=getty@tty1.service'))
})

await test('install writes the real unit under the requested system root', async () => {
  const root = temp_root()
  const run = fake_runner()
  const code = await install({ root, prefix: '/opt/dominux', run })
  assert.equal(code, 0)
  const path = `${root}/etc/systemd/system/${DM_UNIT}`
  assert.equal(dm_paths({ root }).unit, path)
  const text = await readFile(path, { encoding: 'utf8' })
  assert.ok(text.includes('ExecStart=/opt/dominux/current/bin/dominux dm greeter'))
  assert.ok(text.includes('Alias=display-manager.service'))
  assert.ok(run.calls.some((argv) => argv.join(' ') === 'systemctl daemon-reload'))
  const pam = await readFile(`${root}/etc/pam.d/dominux`, { encoding: 'utf8' })
  assert.ok(pam.startsWith('#%PAM-1.0\n'))
  assert.ok(pam.includes('auth'))
  assert.ok(pam.includes('pam_unix.so'))
  assert.equal(pam.includes('@include'), false)
  assert.equal(pam.includes('include common-'), false)
  await remove(root, { recursive: true })
})

await test('the saved state round-trips the resolved previous manager', () => {
  const text = render_state({
    previous: 'sddm.service',
    previousPath: '/usr/lib/systemd/system/sddm.service',
    previousEnabled: true,
    defaultTarget: 'graphical.target',
  })
  const parsed = JSON.parse(text)
  assert.equal(parsed.previous, 'sddm.service')
  assert.equal(parsed.previousPath, '/usr/lib/systemd/system/sddm.service')
  assert.equal(parsed.previousEnabled, true)
  assert.equal(parsed.defaultTarget, 'graphical.target')
  assert.ok(text.endsWith('\n'))
})

await test('state pointing at our own unit is never recorded as the previous manager', () => {
  const state = normalize_state({ previous: DM_UNIT, previousPath: '/etc/systemd/system/dominux-dm.service' })
  assert.equal(state.previous, null)
  assert.equal(state.previousPath, null)
  assert.equal(state.previousEnabled, false)
})

await test('resolve_previous prefers the resolved alias and ignores our unit', () => {
  assert.equal(resolve_previous({ alias: '/usr/lib/systemd/system/gdm.service' }), 'gdm.service')
  assert.equal(resolve_previous({ alias: '/usr/lib/systemd/system/lightdm.service' }), 'lightdm.service')
  assert.equal(resolve_previous({ alias: '/etc/systemd/system/dominux-dm.service' }), null)
  assert.equal(resolve_previous({ alias: '/etc/systemd/system/display-manager.service' }), null)
  assert.equal(
    resolve_previous({
      alias: '/etc/systemd/system/dominux-dm.service',
      enabled: ['ly.service', 'gdm.service'],
    }),
    'ly.service',
  )
  assert.equal(resolve_previous({ alias: null, enabled: [] }), null)
  assert.equal(resolve_previous({ alias: '/etc/systemd/system/foo.target', enabled: ['sddm.service'] }), 'sddm.service')
  assert.equal(unit_name('/usr/lib/systemd/system/sddm.service'), 'sddm.service')
  assert.equal(unit_name('/etc/systemd/system/graphical.target'), null)
})

await test('current_display_manager follows display-manager.service to the resolved unit', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner(resolves_to(alias, '/usr/lib/systemd/system/sddm.service'))
  assert.equal(await current_display_manager({ root, run }), 'sddm.service')
  const ours = fake_runner(resolves_to(alias, `${root}/etc/systemd/system/${DM_UNIT}`))
  assert.equal(await current_display_manager({ root, run: ours }), DM_UNIT)
})

await test('enable records sddm and its resolved unit path in a temp root', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner({
    ...resolves_to(alias, '/usr/lib/systemd/system/sddm.service'),
    'systemctl is-enabled dominux-dm.service': { stdout: 'disabled\n' },
  })
  const code = await enable({ root, prefix: '/opt/dominux', run })
  assert.equal(code, 0)
  const state = JSON.parse(await readFile(state_path({ root }), { encoding: 'utf8' }))
  assert.equal(state.previous, 'sddm.service')
  assert.equal(state.previousPath, '/usr/lib/systemd/system/sddm.service')
  assert.equal(state.previousEnabled, true)
  assert.equal(state.defaultTarget, 'graphical.target')
  assert.ok(run.calls.some((argv) => argv.join(' ') === 'systemctl disable sddm.service'))
  assert.ok(run.calls.some((argv) => argv.join(' ') === `ln -sfn ${root}/etc/systemd/system/${DM_UNIT} ${alias}`))
  const unit = await readFile(`${root}/etc/systemd/system/${DM_UNIT}`, { encoding: 'utf8' })
  assert.ok(unit.includes('ExecStart=/opt/dominux/current/bin/dominux dm greeter'))
  await remove(root, { recursive: true })
})

await test('a second enable keeps the first recorded previous manager', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const first = fake_runner({
    ...resolves_to(alias, '/usr/lib/systemd/system/sddm.service'),
    'systemctl is-enabled dominux-dm.service': { stdout: 'disabled\n' },
  })
  assert.equal(await enable({ root, prefix: '/opt/dominux', run: first }), 0)
  const before = await readFile(state_path({ root }), { encoding: 'utf8' })
  const second = fake_runner({
    ...resolves_to(alias, `${root}/etc/systemd/system/${DM_UNIT}`),
    'systemctl is-enabled dominux-dm.service': { stdout: 'enabled\n' },
  })
  assert.equal(await enable({ root, prefix: '/opt/dominux', run: second }), 0)
  assert.equal(await readFile(state_path({ root }), { encoding: 'utf8' }), before)
  await remove(root, { recursive: true })
})

await test('enable with no previous manager records null and restores the old target', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner({
    [`readlink -f ${alias}`]: { success: false, stderr: 'No such file or directory' },
    'systemctl get-default': { stdout: 'multi-user.target\n' },
  })
  assert.equal(await enable({ root, prefix: '/opt/dominux', run }), 0)
  const state = await read_state({ root })
  assert.equal(state.previous, null)
  assert.equal(state.previousPath, null)
  assert.equal(state.previousEnabled, false)
  assert.equal(state.defaultTarget, 'multi-user.target')

  const restore = fake_runner({
    'systemctl is-enabled dominux-dm.service': { stdout: 'enabled\n' },
  })
  assert.equal(await disable({ root, run: restore, now: true }), 0)
  assert.ok(restore.calls.some((argv) => argv.join(' ') === `systemctl disable --now ${DM_UNIT}`))
  assert.ok(restore.calls.some((argv) => argv.join(' ') === `rm -f ${alias}`))
  assert.ok(restore.calls.some((argv) => argv.join(' ') === 'systemctl set-default multi-user.target'))
  assert.ok(!restore.calls.some((argv) => argv.includes('start')))
  assert.equal((await read_state({ root })).previous, null)
  await remove(root, { recursive: true })
})

await test('restore enables the recorded manager and recreates its alias', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner({
    ...resolves_to(alias, '/usr/lib/systemd/system/sddm.service'),
    'systemctl is-enabled dominux-dm.service': { stdout: 'disabled\n' },
  })
  assert.equal(await enable({ root, prefix: '/opt/dominux', run }), 0)

  const restore = fake_runner({
    'systemctl is-enabled dominux-dm.service': { stdout: 'enabled\n' },
  })
  assert.equal(await disable({ root, run: restore, now: true }), 0)
  assert.ok(restore.calls.some((argv) => argv.join(' ') === `systemctl disable --now ${DM_UNIT}`))
  assert.ok(restore.calls.some((argv) => argv.join(' ') === 'systemctl enable sddm.service'))
  assert.ok(restore.calls.some((argv) => argv.join(' ') === `ln -sfn /usr/lib/systemd/system/sddm.service ${alias}`))
  assert.ok(restore.calls.some((argv) => argv.join(' ') === 'systemctl start sddm.service'))
  assert.ok(restore.calls.some((argv) => argv.join(' ') === 'systemctl set-default graphical.target'))
  await remove(root, { recursive: true })
})

await test('disable is idempotent when our unit is already gone', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner({
    'systemctl is-enabled dominux-dm.service': { success: false, stderr: 'No such unit' },
  })
  assert.equal(await disable({ root, run }), 0)
  assert.ok(run.calls.some((argv) => argv.join(' ') === `rm -f ${alias}`))
  assert.ok(run.calls.some((argv) => argv.join(' ') === 'systemctl daemon-reload'))
  assert.ok(!run.calls.some((argv) => argv.join(' ') === `systemctl disable ${DM_UNIT}`))
  assert.equal(await disable({ root, run }), 0)
  await remove(root, { recursive: true }).catch(the_error)
})

await test('enable_plan disables the previous manager and points the alias at ours', () => {
  const plan = enable_plan({
    previous: 'gdm.service',
    previousEnabled: true,
    unitPath: '/etc/systemd/system/dominux-dm.service',
    aliasPath: '/etc/systemd/system/display-manager.service',
    now: true,
  })
  assert.deepEqual(plan, [
    ['systemctl', 'disable', 'gdm.service'],
    ['systemctl', 'enable', DM_UNIT],
    ['ln', '-sfn', '/etc/systemd/system/dominux-dm.service', '/etc/systemd/system/display-manager.service'],
    ['systemctl', 'set-default', 'graphical.target'],
    ['systemctl', 'daemon-reload'],
    ['systemctl', 'restart', DM_ALIAS],
  ])
})

await test('restore_plan stops ours first, then re-enables the recorded manager', () => {
  const plan = restore_plan({
    previous: 'lightdm.service',
    previousPath: '/usr/lib/systemd/system/lightdm.service',
    previousEnabled: true,
    defaultTarget: 'graphical.target',
    now: true,
  })
  assert.deepEqual(plan, [
    ['systemctl', 'disable', '--now', DM_UNIT],
    ['systemctl', 'enable', 'lightdm.service'],
    ['ln', '-sfn', '/usr/lib/systemd/system/lightdm.service', '/etc/systemd/system/display-manager.service'],
    ['systemctl', 'start', 'lightdm.service'],
    ['systemctl', 'set-default', 'graphical.target'],
    ['systemctl', 'daemon-reload'],
  ])
})

await test('restore_plan without a previous manager only removes our alias', () => {
  const plan = restore_plan({
    previous: null,
    previousPath: null,
    previousEnabled: false,
    defaultTarget: 'multi-user.target',
    oursEnabled: true,
    now: false,
  })
  assert.deepEqual(plan, [
    ['systemctl', 'disable', DM_UNIT],
    ['rm', '-f', '/etc/systemd/system/display-manager.service'],
    ['systemctl', 'set-default', 'multi-user.target'],
    ['systemctl', 'daemon-reload'],
  ])
})

await test('the unit name and the common manager list are stable', () => {
  assert.equal(DM_UNIT, 'dominux-dm.service')
  for (const name of ['gdm.service', 'sddm.service', 'lightdm.service', 'ly.service', 'greetd.service']) {
    assert.ok(KNOWN_DMS.includes(name), `${name} is recognised`)
  }
})

await test('the ExecStart root follows --prefix and the system paths stay absolute', () => {
  assert.equal(root_of({ prefix: '/opt/dominux' }), '/opt/dominux/current')
  assert.equal(dm_paths({ root: '' }).unit, `/etc/systemd/system/${DM_UNIT}`)
  assert.equal(dm_paths({ root: '' }).alias, `/etc/systemd/system/${DM_ALIAS}`)
  assert.equal(state_path({ root: '' }), '/var/lib/dominux/dm.json')
  assert.equal(dm_paths({ root: '/tmp/root' }).unit, `/tmp/root/etc/systemd/system/${DM_UNIT}`)
})
