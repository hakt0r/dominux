// install-manager — `dominux install --manager` and the boolean install flags.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { parse } from '../tools/cli/args.js'
import { DM_UNIT, dm_paths } from '../tools/dm/manager.js'
import { install_manager } from '../tools/cli/install-manager.js'
import { install_pam, install_system } from '../tools/cli/install.js'

let serial = 0
const temp_root = () => `/tmp/dominux-install-manager-${Date.now()}-${serial++}`
const the_error = (error) => error

const fake_runner = (answers = {}) => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    const key = argv.join(' ')
    const answer = Object.keys(answers).find((pattern) => key === pattern || key.includes(pattern))
    if (answer === undefined) return { success: true, stdout: '', stderr: '' }
    const value = answers[answer]
    if (value instanceof Error) return value
    return { success: value.success !== false, stdout: value.stdout ?? '', stderr: value.stderr ?? '' }
  }
  runner.calls = calls
  return runner
}

const resolves_to = (alias, target, extra = {}) => ({
  [`readlink -f ${alias}`]: { stdout: `${target}\n` },
  [`test -e ${target}`]: { success: true },
  [`systemctl is-enabled ${target.split('/').pop()}`]: { stdout: 'enabled\n' },
  'systemctl get-default': { stdout: 'graphical.target\n' },
  ...extra,
})

const capture = async (fn) => {
  const lines = [], warns = []
  const log = console.log, warn = console.warn
  console.log = (line) => lines.push(String(line))
  console.warn = (line) => warns.push(String(line))
  try {
    const code = await fn()
    return { code, lines, warns, text: lines.join('\n'), warning: warns.join('\n') }
  } finally {
    console.log = log
    console.warn = warn
  }
}

await test('install accepts --manager and --bootsplash as boolean flags', () => {
  const parsed = parse(['install', '--prefix', '/opt/dominux', '--manager', '--bootsplash', '--now'])
  assert.equal(parsed.flags.manager, true)
  assert.equal(parsed.flags.bootsplash, true)
  assert.equal(parsed.flags.now, true)
  assert.equal(parsed.flags.prefix, '/opt/dominux')
})

await test('--manager installs the unit and PAM, records the previous manager and enables graphical', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner(resolves_to(alias, '/usr/lib/systemd/system/sddm.service'))
  const code = await install_manager({ manager: true, root, prefix: '/opt/dominux', run })
  assert.equal(code, 0)
  const unit = await readFile(`${root}/etc/systemd/system/${DM_UNIT}`, { encoding: 'utf8' })
  assert.ok(unit.includes('ExecStart=/opt/dominux/current/bin/dominux dm greeter'))
  const pam = await readFile(`${root}/etc/pam.d/dominux`, { encoding: 'utf8' })
  assert.ok(pam.startsWith('#%PAM-1.0\n'))
  assert.ok(pam.includes('pam_unix.so'))
  assert.equal(pam.includes('@include'), false)
  const state = JSON.parse(await readFile(`${root}/var/lib/dominux/dm.json`, { encoding: 'utf8' }))
  assert.equal(state.previous, 'sddm.service')
  assert.equal(state.previousPath, '/usr/lib/systemd/system/sddm.service')
  assert.equal(state.defaultTarget, 'graphical.target')
  assert.ok(run.calls.some((argv) => argv.join(' ') === 'systemctl disable sddm.service'))
  assert.ok(run.calls.some((argv) => argv.join(' ') === `systemctl enable ${DM_UNIT}`))
  assert.ok(run.calls.some((argv) => argv.join(' ') === `ln -sfn ${root}/etc/systemd/system/${DM_UNIT} ${alias}`))
  assert.ok(run.calls.some((argv) => argv.join(' ') === 'systemctl set-default graphical.target'))
  await remove(root, { recursive: true })
})

await test('--manager --dry-run prints every write and systemctl command and changes nothing', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner(resolves_to(alias, '/usr/lib/systemd/system/sddm.service'))
  const { code, text } = await capture(() =>
    install_manager({ manager: true, root, prefix: '/opt/dominux', dryRun: true, run })
  )
  assert.equal(code, 0)
  assert.ok(text.includes(`would: install ${root}/etc/systemd/system/${DM_UNIT}`))
  assert.ok(text.includes(`would: install ${root}/etc/pam.d/dominux`))
  assert.ok(text.includes(`would: install ${root}/var/lib/dominux/dm.json`))
  assert.ok(text.includes('would: systemctl disable sddm.service'))
  assert.ok(text.includes(`would: systemctl enable ${DM_UNIT}`))
  assert.ok(text.includes('would: systemctl set-default graphical.target'))
  assert.equal((await readFile(`${root}/etc/systemd/system/${DM_UNIT}`).catch(the_error)) instanceof Error, true)
  assert.equal((await readFile(`${root}/etc/pam.d/dominux`).catch(the_error)) instanceof Error, true)
  assert.equal((await readFile(`${root}/var/lib/dominux/dm.json`).catch(the_error)) instanceof Error, true)
  assert.equal(
    run.calls.some((argv) => argv[0] === 'ln' || (argv[0] === 'systemctl' && /^(enable|disable)$/.test(argv[1] ?? ''))),
    false,
  )
  await remove(root, { recursive: true }).catch(the_error)
})

await test('--manager ensures graphical.target even when the saved target was multi-user', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const run = fake_runner({
    ...resolves_to(alias, '/usr/lib/systemd/system/sddm.service'),
    'systemctl get-default': { stdout: 'multi-user.target\n' },
  })
  const code = await install_manager({ manager: true, root, prefix: '/opt/dominux', run })
  assert.equal(code, 0)
  assert.ok(run.calls.some((argv) => argv.join(' ') === 'systemctl set-default graphical.target'))
  const state = JSON.parse(await readFile(`${root}/var/lib/dominux/dm.json`, { encoding: 'utf8' }))
  assert.equal(state.defaultTarget, 'multi-user.target')
  await remove(root, { recursive: true })
})

await test('--manager re-running keeps the first saved previous manager and reports no changes', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const first = fake_runner(resolves_to(alias, '/usr/lib/systemd/system/sddm.service'))
  assert.equal(await install_manager({ manager: true, root, prefix: '/opt/dominux', run: first }), 0)
  const before = await readFile(`${root}/var/lib/dominux/dm.json`, { encoding: 'utf8' })
  const second = fake_runner(resolves_to(alias, `${root}/etc/systemd/system/${DM_UNIT}`))
  const { code, text } = await capture(() =>
    install_manager({ manager: true, root, prefix: '/opt/dominux', run: second })
  )
  assert.equal(code, 0)
  assert.ok(text.includes('already installed'))
  assert.equal(await readFile(`${root}/var/lib/dominux/dm.json`, { encoding: 'utf8' }), before)
  assert.deepEqual(second.calls.filter((argv) => argv[0] === 'systemctl' && argv[1] !== 'get-default'), [])
  await remove(root, { recursive: true })
})

await test('--manager --now starts an inactive manager on an idempotent rerun', async () => {
  const root = temp_root()
  const alias = dm_paths({ root }).alias
  const first = fake_runner(resolves_to(alias, '/usr/lib/systemd/system/sddm.service'))
  assert.equal(await install_manager({ manager: true, root, prefix: '/opt/dominux', run: first }), 0)
  const second = fake_runner({
    ...resolves_to(alias, `${root}/etc/systemd/system/${DM_UNIT}`),
    'systemctl is-active dominux-dm.service': { stdout: 'inactive\n' },
  })
  assert.equal(await install_manager({ manager: true, root, prefix: '/opt/dominux', now: true, run: second }), 0)
  assert.ok(second.calls.some((argv) => argv.join(' ') === 'systemctl start dominux-dm.service'))
  await remove(root, { recursive: true })
})

await test('install_pam generates the inline stack under the system root', async () => {
  const root = temp_root()
  await capture(() => install_pam({ root }))
  const text = await readFile(`${root}/etc/pam.d/dominux`, { encoding: 'utf8' })
  assert.ok(text.startsWith('#%PAM-1.0\n'))
  assert.ok(text.includes('pam_unix.so'))
  assert.equal(text.includes('@include'), false)
  await remove(root, { recursive: true })
})

await test('install_pam inlines common-* files from the root and skips rewrites on dry-run', async () => {
  const root = temp_root()
  await mkdir(`${root}/etc/pam.d`, { recursive: true })
  await writeFile(`${root}/etc/pam.d/common-auth`, 'auth required pam_unix.so\n')
  const dry = await capture(() => install_pam({ root, dryRun: true }))
  assert.ok(dry.text.includes(`would: install ${root}/etc/pam.d/dominux`))
  assert.equal((await readFile(`${root}/etc/pam.d/dominux`).catch(the_error)) instanceof Error, true)
  await capture(() => install_pam({ root }))
  const text = await readFile(`${root}/etc/pam.d/dominux`, { encoding: 'utf8' })
  assert.ok(text.includes('auth required pam_unix.so'))
  assert.ok(text.includes('account    required   pam_unix.so'))
  await remove(root, { recursive: true })
})

await test('install --manager --bootsplash warns once and reruns both flags when not root', async () => {
  const run = fake_runner({ 'id -u': { stdout: '1000\n' } })
  const { code, text, warning } = await capture(() =>
    install_system({ manager: true, bootsplash: true, prefix: '/opt/dominux', run })
  )
  assert.equal(code, 0)
  assert.ok(warning.includes('needs root'))
  assert.ok(text.includes(
    'sudo /opt/dominux/current/bin/dominux install --prefix /opt/dominux --no-service --manager --bootsplash',
  ))
  assert.deepEqual(run.calls, [['id', '-u']])
})

await test('--manager warns with an exact sudo command when not root and calls no systemctl', async () => {
  const run = fake_runner({ 'id -u': { stdout: '1000\n' } })
  const { code, text, warning } = await capture(() =>
    install_manager({ manager: true, prefix: '/opt/dominux', now: true, run })
  )
  assert.equal(code, 0)
  assert.ok(warning.includes('needs root'))
  assert.ok(text.includes(
    'sudo /opt/dominux/current/bin/dominux install --prefix /opt/dominux --no-service --manager --now',
  ))
  assert.deepEqual(run.calls, [['id', '-u']])
})
