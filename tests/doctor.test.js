// doctor — the install check must tell a dev checkout apart from an installed
// tree and still compare the manifest in the latter case.

import { assert, test } from 'test:runner'
import { install_check, is_dev_checkout } from '../tools/cli/doctor.js'

await test('a dev checkout is a healthy install, not a missing manifest', async () => {
  const share = '/home/user1/.local/share/dominux/dev'
  assert.equal(is_dev_checkout(share), true)
  const row = await install_check(share)
  assert.equal(row.name, 'install')
  assert.equal(row.ok, true)
  assert.ok(row.detail.includes('dev checkout'))
  assert.equal(row.hint, null)
})

await test('an installed tree without a manifest still fails', async () => {
  const share = `/tmp/dominux-doctor-${Date.now()}/share/dominux`
  assert.equal(is_dev_checkout(share), false)
  const row = await install_check(share)
  assert.equal(row.ok, false)
  assert.ok(row.detail.includes('no manifest'))
})
