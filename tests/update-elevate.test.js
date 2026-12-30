// update-elevate — non-root updates of a root-owned prefix re-exec through sudo,
// preserving the update flags, while dry-run, check, root and user prefixes do not.

import { assert, test } from 'test:runner'
import { chmod, mkdir, remove } from 'rt:io'
import { elevate_update, needs_elevation, run, sudo_update_argv } from '../tools/cli/update.js'

let serial = 0
const temp_dir = async () => {
  const dir = `/tmp/dominux-update-elevate-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}
const the_error = (error) => error
const fake_runner = (answers = {}) => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    const key = argv.join(' ')
    if (key === 'id -u') return { success: true, stdout: answers.uid ?? '1000\n', stderr: '' }
    if (argv[0] === 'sudo') {
      const answer = answers.sudo
      if (answer instanceof Error) return answer
      if (answer !== undefined) return answer
      return { success: true, code: 0, stdout: '', stderr: '' }
    }
    return { success: true, stdout: '', stderr: '' }
  }
  runner.calls = calls
  return runner
}
const capture = async (fn) => {
  const lines = [], errors = []
  const log = console.log, error = console.error
  console.log = (line) => lines.push(String(line))
  console.error = (line) => errors.push(String(line))
  try {
    const code = await fn()
    return { code, text: lines.join('\n'), error: errors.join('\n') }
  } finally {
    console.log = log
    console.error = error
  }
}

await test('a non-root update of /opt/dominux re-execs sudo with the exact update flags', async () => {
  const runner = fake_runner({ uid: '1000\n' })
  const flags = {
    prefix: '/opt/dominux',
    version: '0.12.7',
    json: true,
    manager: true,
    bootsplash: true,
    run: runner,
  }
  const code = await run([], flags)
  assert.equal(code, 0)
  const sudo = runner.calls.find((argv) => argv[0] === 'sudo')
  assert.deepEqual(sudo, [
    'sudo',
    '/opt/dominux/current/bin/dominux',
    'update',
    '--prefix',
    '/opt/dominux',
    '--version',
    '0.12.7',
    '--json',
    '--manager',
    '--bootsplash',
  ])
})

await test('sudo_update_argv forwards a positional version when --version was parsed as a boolean', () => {
  const argv = sudo_update_argv('/opt/dominux', ['0.12.7'], { prefix: '/opt/dominux', version: true })
  assert.deepEqual(argv, [
    'sudo',
    '/opt/dominux/current/bin/dominux',
    'update',
    '--prefix',
    '/opt/dominux',
    '--version',
    '0.12.7',
  ])
})

await test('dry-run never elevates and prints the plan', async () => {
  const runner = fake_runner({ uid: '1000\n' })
  const original = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ version: '9.9.9', url: 'https://example.test/dominux-9.9.9.tar.gz' }),
  })
  try {
    const { code, text } = await capture(() =>
      run([], { prefix: '/opt/dominux', dryRun: true, run: runner })
    )
    assert.equal(code, 0)
    assert.deepEqual(runner.calls, [])
    assert.ok(text.includes('would: update'))
  } finally {
    globalThis.fetch = original
  }
})

await test('check, root and a user-writable prefix do not elevate', async () => {
  const no_calls = fake_runner()
  assert.equal(await needs_elevation({ dryRun: true, run: no_calls }, '/opt/dominux'), false)
  assert.equal(await needs_elevation({ check: true, run: no_calls }, '/opt/dominux'), false)
  assert.equal(no_calls.calls.length, 0)
  const root = fake_runner({ uid: '0\n' })
  assert.equal(await needs_elevation({ run: root }, '/opt/dominux'), false)
  assert.deepEqual(root.calls, [['id', '-u']])
  const dir = await temp_dir()
  try {
    await chmod(dir, 0o777)
    const user = fake_runner({ uid: '1000\n' })
    assert.equal(await elevate_update([], { prefix: dir, version: '0.12.7', run: user }), null)
    assert.equal(user.calls.some((argv) => argv[0] === 'sudo'), false)
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('a missing or denied sudo falls back to the exact sudo update command', async () => {
  const missing = fake_runner({ uid: '1000\n', sudo: new Error('spawn sudo ENOENT') })
  const first = await capture(() =>
    run([], { prefix: '/opt/dominux', version: '0.12.7', run: missing })
  )
  assert.equal(first.code, 1)
  assert.ok(first.error.includes('spawn sudo ENOENT'))
  assert.ok(first.error.includes(
    'sudo /opt/dominux/current/bin/dominux update --prefix /opt/dominux --version 0.12.7',
  ))
  const denied = fake_runner({
    uid: '1000\n',
    sudo: { success: false, code: 1, stderr: 'sudo: a password is required' },
  })
  const second = await capture(() =>
    run([], { prefix: '/opt/dominux', version: '0.12.7', run: denied })
  )
  assert.equal(second.code, 1)
  assert.ok(second.error.includes('sudo: a password is required'))
  assert.ok(second.error.includes(
    'sudo /opt/dominux/current/bin/dominux update --prefix /opt/dominux --version 0.12.7',
  ))
})
