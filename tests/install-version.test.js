// install-version — the installer derives another version's GitHub Release URL
// by rewriting both the tag and the asset name, then reads its SHA256SUMS.

import { assert, test } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import { run } from '../tools/cli/exec.js'

const SCRIPT = new URL('../site/install.sh', import.meta.url).pathname
const DIGEST = 'c'.repeat(64)
const encoder = new TextEncoder()
let serial = 0

const the_error = (error) => error
const temp_dir = async () => {
  const dir = `/tmp/dominux-install-version-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}
const write = (path, text) => writeFile(path, encoder.encode(text))

await test('dry-run derives the versioned release URL and reads its SHA256SUMS', async () => {
  const dir = await temp_dir()
  try {
    await mkdir(`${dir}/release`)
    await write(
      `${dir}/latest.json`,
      `{"version":"1.0.0","url":"file://${dir}/release/v1.0.0/dominux-1.0.0-linux-x86_64.gz","sha256":"${'a'.repeat(64)}"}\n`,
    )
    await mkdir(`${dir}/release/v1.1.0`)
    await write(
      `${dir}/release/v1.1.0/SHA256SUMS`,
      `${DIGEST}  dominux-1.1.0-linux-x86_64.gz\n`,
    )
    const result = await run(['sh', SCRIPT, '--dry-run'], {
      env: {
        HOME: `${dir}/home`,
        DOMINUX_LATEST_URL: `file://${dir}/latest.json`,
        DOMINUX_VERSION: '1.1.0',
      },
      stdout: { encoding: 'utf8' },
      stderr: { encoding: 'utf8' },
    })
    assert.equal(result.success, true, result.stderr)
    assert.ok(result.stdout.includes(`file://${dir}/release/v1.1.0/dominux-1.1.0-linux-x86_64.gz`))
    assert.ok(result.stdout.includes(DIGEST))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})
