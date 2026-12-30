// update-url — versioned updates rewrite every version occurrence in a release
// URL (tag and asset name) and resolve the matching GitHub Release SHA256SUMS.

import { assert, test } from 'test:runner'
import { sums_url, version_url } from '../tools/cli/update.js'

const RELEASE_BASE = 'https://github.com/hakt0r/dominux/releases/download'

await test('version_url rewrites the tag and the artifact name', () => {
  const url = `${RELEASE_BASE}/v0.12.8/dominux-0.12.8-linux-x86_64.gz`
  assert.equal(
    version_url(url, '0.12.8', '0.12.9'),
    `${RELEASE_BASE}/v0.12.9/dominux-0.12.9-linux-x86_64.gz`,
  )
})

await test('version_url escapes dots instead of treating them as wildcards', () => {
  const url = `${RELEASE_BASE}/v0.12.8/dominux-0x12x8.gz`
  assert.equal(version_url(url, '0.12.8', '0.12.9'), `${RELEASE_BASE}/v0.12.9/dominux-0x12x8.gz`)
})

await test('sums_url points at the SHA256SUMS asset beside a GitHub release artifact', () => {
  const url = `${RELEASE_BASE}/v0.12.8/dominux-0.12.8-linux-x86_64.gz`
  assert.equal(sums_url(url), `${RELEASE_BASE}/v0.12.8/SHA256SUMS`)
  assert.equal(sums_url('https://dominux.hktr.de/releases/dominux-0.12.8-linux-x86_64.gz'), null)
  assert.equal(sums_url(null), null)
})
