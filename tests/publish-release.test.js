// publish-release — the GitHub Releases publisher validates the manifest and
// artifact before touching the API and prints every asset in a dry run.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { run } from '../tools/cli/exec.js'

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const SCRIPT = `${ROOT}/scripts/publish-release.sh`
const ARTIFACT = 'dominux-1.0.0-linux-x86_64.gz'
const DIGEST = 'a'.repeat(64)
const encoder = new TextEncoder()
let serial = 0

const the_error = (error) => error
const temp_dir = async () => {
  const dir = `/tmp/dominux-publish-release-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}
const write = (path, text) => writeFile(path, encoder.encode(text))
const fixture = async (dir, { url = `https://github.com/hakt0r/dominux/releases/download/v1.0.0/${ARTIFACT}`, artifact = true } = {}) => {
  await write(
    `${dir}/latest.json`,
    `{"version":"1.0.0","url":"${url}","sha256":"${DIGEST}","size":1,"commit":"${'b'.repeat(40)}","notes":"test"}\n`,
  )
  await write(`${dir}/SHA256SUMS`, `${DIGEST}  ${ARTIFACT}\n`)
  if (artifact) await write(`${dir}/${ARTIFACT}`, 'gz-data')
}
const publish = (dir, args = [], env = {}) =>
  run(['sh', SCRIPT, '--release-dir', dir, ...args], {
    env,
    stdout: { encoding: 'utf8' },
    stderr: { encoding: 'utf8' },
  })

const sha_of_file = async (path) => {
  const bytes = await readFile(path)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

await test('dry-run validates the artifact and lists the GitHub Release assets', async () => {
  const dir = await temp_dir()
  try {
    await fixture(dir)
    const actual = await sha_of_file(`${dir}/${ARTIFACT}`)
    await write(
      `${dir}/latest.json`,
      `{"version":"1.0.0","url":"https://github.com/hakt0r/dominux/releases/download/v1.0.0/${ARTIFACT}","sha256":"${actual}","size":7,"commit":"${'b'.repeat(40)}","notes":"test"}\n`,
    )
    await write(`${dir}/SHA256SUMS`, `${actual}  ${ARTIFACT}\n`)
    const result = await publish(dir, ['--dry-run'])
    assert.equal(result.success, true, result.stderr)
    assert.ok(result.stdout.includes(`https://github.com/hakt0r/dominux/releases/download/v1.0.0/${ARTIFACT}`))
    assert.ok(result.stdout.includes(`  upload   ${ARTIFACT}`))
    assert.ok(result.stdout.includes('  upload   SHA256SUMS'))
    assert.ok(result.stdout.includes('  upload   latest.json'))
    assert.ok(result.stdout.includes('  tag      v1.0.0'))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('publish refuses a missing artifact', async () => {
  const dir = await temp_dir()
  try {
    await fixture(dir, { artifact: false })
    const result = await publish(dir, ['--dry-run'])
    assert.equal(result.success, false)
    assert.ok(result.stderr.includes('artifact not found'))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('publish refuses an artifact whose digest does not match the manifest', async () => {
  const dir = await temp_dir()
  try {
    await fixture(dir)
    const result = await publish(dir, ['--dry-run'])
    assert.equal(result.success, false)
    assert.ok(result.stderr.includes('does not match manifest'))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})
