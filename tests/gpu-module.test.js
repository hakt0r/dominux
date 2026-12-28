// gpu-module — the bar needs the rt:gpu plugin, but it is reached through
// navigator.gpu rather than an import, so the standalone build must stage it and
// the compiled bundle's allowlist must name it.

import { test, assert } from 'test:runner'
import { readFile } from 'rt:io'

const gpu_url = new URL('../src/bar/gpu.js', import.meta.url)
const frames_url = new URL('../src/x11p/frames.js', import.meta.url)
const build_url = new URL('../scripts/build-release.sh', import.meta.url)

await test('the GPU consumers name the rt:gpu module in their diagnostics', async () => {
  for (const url of [gpu_url, frames_url]) {
    const source = await readFile(url.pathname, { encoding: 'utf8' })
    assert.ok(source.includes('navigator.gpu'), `${url.pathname} still probes navigator.gpu`)
    assert.ok(source.includes('rt:gpu'), `${url.pathname} names rt:gpu for the compiled allowlist`)
  }
})

await test('the standalone module pruner keeps rt:gpu when a source uses navigator.gpu', async () => {
  const script = await readFile(build_url.pathname, { encoding: 'utf8' })
  assert.ok(script.includes('navigator\\.gpu'), 'build-release scans sources for navigator.gpu')
  assert.ok(script.includes("printf 'S rt:gpu\\n'"), 'the scan queues rt:gpu for staging')
})
