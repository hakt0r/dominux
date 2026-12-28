// update-digest — update hashing does not depend on ops.op_web_digest and
// fails with a manual-update hint when no digest path is available.

import { assert, test } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import { MANUAL_UPDATE_HINT, sha256_file } from '../tools/cli/update.js'

const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const encoder = new TextEncoder()
const the_error = (error) => error

const fixture = async () => {
  const dir = `/tmp/dominux-digest-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(dir)
  const path = `${dir}/abc.bin`
  await writeFile(path, encoder.encode('abc'))
  return { dir, path }
}

await test('sha256_file verifies through crypto.subtle when available', async () => {
  const { dir, path } = await fixture()
  try {
    assert.equal(await sha256_file(path), ABC_SHA256)
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('sha256_file falls back to sha256sum when op_web_digest is missing', async () => {
  const { dir, path } = await fixture()
  const missing_op = {
    digest: async () => {
      throw new TypeError('ops.op_web_digest is not a function')
    },
  }
  try {
    const digest = await sha256_file(path, { subtle: missing_op })
    assert.equal(digest, ABC_SHA256, 'the external sha256sum fallback matches the vector')
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('sha256_file fails with a clear manual-update hint when no digest path works', async () => {
  const { dir, path } = await fixture()
  const missing_op = {
    digest: async () => {
      throw new TypeError('ops.op_web_digest is not a function')
    },
  }
  const no_sum = async () => null
  try {
    const digest = await sha256_file(path, { subtle: missing_op, run_trimmed: no_sum })
    assert.ok(digest instanceof Error, 'the failure is returned as a value')
    assert.ok(digest.message.includes(MANUAL_UPDATE_HINT), 'the error carries the manual update hint')
    assert.ok(digest.message.includes('op_web_digest'), 'the error names the missing op')
    assert.equal(digest.manual_update, true)
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('the fallback reports the sha256sum output verbatim', async () => {
  const { dir, path } = await fixture()
  const calls = []
  const runner = async (argv) => {
    calls.push(argv)
    return `${ABC_SHA256}  ${path}\n`
  }
  try {
    assert.equal(await sha256_file(path, { subtle: null, run_trimmed: runner }), ABC_SHA256)
    assert.deepEqual(calls, [['sha256sum', path]])
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})
