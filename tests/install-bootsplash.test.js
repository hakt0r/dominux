// install-bootsplash — equivalent detection, splash config, DM state and GRUB drop-in.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { install_bootsplash, render_grub_dropin } from '../tools/cli/install-bootsplash.js'

let serial = 0
const temp_root = () => `/tmp/dominux-install-bootsplash-${Date.now()}-${serial++}`
const the_error = (error) => error
const decoder = new TextDecoder()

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

const grub_root = async () => {
  const root = temp_root()
  await mkdir(`${root}/etc/default`)
  await writeFile(`${root}/etc/default/grub`, 'GRUB_TIMEOUT=5\n')
  return root
}

const grub_answers = () => ({
  'command -v update-grub': { stdout: '/usr/sbin/update-grub\n' },
})

const read_text = async (path) => {
  const bytes = await readFile(path).catch(the_error)
  return bytes instanceof Error ? null : decoder.decode(bytes)
}

const read_json = async (path) => {
  const text = await read_text(path)
  return text === null ? null : JSON.parse(text)
}

await test('without an equivalent it writes splash config and a GRUB quiet drop-in, then updates GRUB', async () => {
  const root = await grub_root()
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run, prefix: '/opt/dominux' }))
  assert.equal(code, 0)
  assert.deepEqual(await read_json(`${root}/etc/dominux.json`), { splash: true })
  assert.equal(await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`), render_grub_dropin())
  assert.ok(render_grub_dropin().includes('quiet vt.global_cursor_default=0'))
  assert.equal(run.calls.some((argv) => argv.join(' ') === 'update-grub'), true)
  assert.ok(text.includes('remove with'))
  await remove(root, { recursive: true })
})

await test('an existing plymouth installation is reported and skipped', async () => {
  const root = await grub_root()
  await mkdir(`${root}/usr/bin`)
  await writeFile(`${root}/usr/bin/plymouth`, '')
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run }))
  assert.equal(code, 0)
  assert.ok(text.includes('plymouth'))
  assert.ok(text.includes('is already configured'))
  assert.ok(text.includes('leaving it alone'))
  assert.equal(await read_text(`${root}/etc/dominux.json`), null)
  assert.equal(await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`), null)
  assert.equal(run.calls.some((argv) => argv.join(' ') === 'update-grub'), false)
  await remove(root, { recursive: true })
})

await test('--force installs the dominux splash even when plymouth is present', async () => {
  const root = await grub_root()
  await mkdir(`${root}/usr/bin`)
  await writeFile(`${root}/usr/bin/plymouth`, '')
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() =>
    install_bootsplash({ root, run, prefix: '/opt/dominux', manager: true, force: true })
  )
  assert.equal(code, 0)
  assert.ok(text.includes('installing anyway'))
  assert.deepEqual(await read_json(`${root}/etc/dominux.json`), { splash: true })
  assert.equal(await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`), render_grub_dropin())
  assert.equal(run.calls.some((argv) => argv.join(' ') === 'update-grub'), true)
  await remove(root, { recursive: true })
})

await test('a second run is idempotent and does not rewrite or update GRUB again', async () => {
  const root = await grub_root()
  assert.equal(await install_bootsplash({ root, run: fake_runner(grub_answers()), manager: true }), 0)
  const config = await read_text(`${root}/etc/dominux.json`)
  const dropin = await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`)
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run, manager: true }))
  assert.equal(code, 0)
  assert.ok(text.includes('already present'))
  assert.equal(await read_text(`${root}/etc/dominux.json`), config)
  assert.equal(await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`), dropin)
  assert.equal(run.calls.some((argv) => argv.join(' ') === 'update-grub'), false)
  await remove(root, { recursive: true })
})

await test('an existing dominux splash service is treated as an equivalent and left alone', async () => {
  const root = await grub_root()
  await mkdir(`${root}/etc/systemd/system`)
  await writeFile(`${root}/etc/systemd/system/dominux-splash.service`, '[Service]\n')
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run }))
  assert.equal(code, 0)
  assert.ok(text.includes('dominux'))
  assert.ok(text.includes('already configured'))
  assert.equal(await read_text(`${root}/etc/dominux.json`), null)
  await remove(root, { recursive: true })
})

await test('an existing config with splash false is updated while keeping other keys', async () => {
  const root = await grub_root()
  await writeFile(`${root}/etc/dominux.json`, `${JSON.stringify({ splash: false, seat: 'seat0' })}\n`)
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run, manager: true }))
  assert.equal(code, 0)
  assert.deepEqual(await read_json(`${root}/etc/dominux.json`), { splash: true, seat: 'seat0' })
  assert.ok(text.includes('enabled splash'))
  await remove(root, { recursive: true })
})

await test('the DM state loses -nosplash while keeping its other fields', async () => {
  const root = await grub_root()
  await mkdir(`${root}/var/lib/dominux`)
  const original = {
    previous: 'sddm.service',
    previousPath: '/usr/lib/systemd/system/sddm.service',
    previousEnabled: true,
    defaultTarget: 'graphical.target',
    instantiated: 'keep',
    serverArgs: ['-nosplash', '-logverbose', 'debug'],
  }
  await writeFile(`${root}/var/lib/dominux/dm.json`, `${JSON.stringify(original)}\n`)
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run, manager: true }))
  assert.equal(code, 0)
  const state = await read_json(`${root}/var/lib/dominux/dm.json`)
  assert.deepEqual(state.serverArgs, ['-logverbose', 'debug'])
  assert.equal(state.previous, 'sddm.service')
  assert.equal(state.instantiated, 'keep')
  assert.ok(text.includes('removed -nosplash'))
  await remove(root, { recursive: true })
})

await test('without GRUB only the splash config is written and the skip is reported', async () => {
  const root = temp_root()
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() => install_bootsplash({ root, run }))
  assert.equal(code, 0)
  assert.deepEqual(await read_json(`${root}/etc/dominux.json`), { splash: true })
  assert.equal(await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`), null)
  assert.ok(text.includes('GRUB not detected'))
  await remove(root, { recursive: true })
})

await test('--bootsplash --dry-run prints writes and update-grub without touching disk', async () => {
  const root = await grub_root()
  const run = fake_runner(grub_answers())
  const { code, text } = await capture(() =>
    install_bootsplash({ root, run, prefix: '/opt/dominux', dryRun: true })
  )
  assert.equal(code, 0)
  assert.ok(text.includes(`would: write ${root}/etc/dominux.json (splash: true)`))
  assert.ok(text.includes(`would: write ${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`))
  assert.ok(text.includes('would: update-grub'))
  assert.equal(await read_text(`${root}/etc/dominux.json`), null)
  assert.equal(await read_text(`${root}/etc/default/grub.d/90-dominux-bootsplash.cfg`), null)
  assert.equal(run.calls.some((argv) => argv.join(' ') === 'update-grub'), false)
  await remove(root, { recursive: true })
})

await test('--bootsplash warns with an exact sudo command when not root and writes nothing', async () => {
  const run = fake_runner({ 'id -u': { stdout: '1000\n' } })
  const { code, text, warning } = await capture(() =>
    install_bootsplash({ bootsplash: true, prefix: '/opt/dominux', run })
  )
  assert.equal(code, 0)
  assert.ok(warning.includes('needs root'))
  assert.ok(text.includes(
    'sudo /opt/dominux/current/bin/dominux install --prefix /opt/dominux --no-service --bootsplash',
  ))
  assert.deepEqual(run.calls, [['id', '-u']])
})
