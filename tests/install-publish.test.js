// install-publish — publish reports rejected renames with the real reason and
// restores an archived version; install refuses a non-writable prefix with the
// existing sudo rerun hint.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import { publish, run as install } from '../tools/cli/install.js'

let serial = 0
const temp_dir = async () => {
  const dir = `/tmp/dominux-install-publish-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}
const the_error = (error) => error
const encoder = new TextEncoder()
const capture = async (fn) => {
  const lines = []
  const log = console.log, warn = console.warn
  console.log = (line) => lines.push(String(line))
  console.warn = (line) => lines.push(String(line))
  try {
    const code = await fn()
    return { code, text: lines.join('\n') }
  } finally {
    console.log = log
    console.warn = warn
  }
}
const fake_runner = (answers = {}) => {
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    const key = argv.join(' ')
    if (key === 'id -u') return { success: true, stdout: answers.uid ?? '1000\n', stderr: '' }
    return { success: true, stdout: '', stderr: '' }
  }
  runner.calls = calls
  return runner
}

await test('publish reports a rejected rename instead of reporting success', async () => {
  const dir = await temp_dir()
  const prefix = `${dir}/prefix`
  try {
    const result = await capture(() =>
      publish(`${dir}/missing-staging`, prefix, '1.0', {})
    )
    assert.ok(result.code instanceof Error)
    assert.ok(result.code.message.includes(`${prefix}/versions/1.0`))
    const target = await stat(`${prefix}/versions/1.0`).catch(the_error)
    assert.ok(target instanceof Error)
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('publish restores the archived version when the new tree cannot be moved', async () => {
  const dir = await temp_dir()
  const prefix = `${dir}/prefix`
  const target = `${prefix}/versions/1.0`
  try {
    await mkdir(target)
    await writeFile(`${target}/keep`, encoder.encode('old-tree'))
    const result = await capture(() =>
      publish(`${dir}/missing-staging`, prefix, '1.0', {})
    )
    assert.ok(result.code instanceof Error)
    const kept = await readFile(`${target}/keep`).catch(the_error)
    assert.ok(!(kept instanceof Error))
    assert.equal(new TextDecoder().decode(kept), 'old-tree')
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('install refuses a non-writable prefix with the exact sudo rerun hint', async () => {
  const runner = fake_runner({ uid: '1000\n' })
  const result = await capture(() =>
    install([], { prefix: '/opt/dominux', run: runner })
  )
  assert.equal(result.code, 1)
  assert.ok(result.text.includes('needs root'))
  assert.ok(result.text.includes(
    'sudo /opt/dominux/current/bin/dominux install --prefix /opt/dominux --no-service',
  ))
  assert.equal(runner.calls.some((argv) => argv[0] === 'sudo'), false)
})
