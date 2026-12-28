// layout-source — a compiled install's docs-only share directory must not shadow
// the embedded theme and wallpaper assets.

import { test, assert } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { share_has_assets } from '../tools/cli/layout.js'

const root = `/tmp/dominux-layout-source-${Date.now()}`

await test('a docs-only installed share does not count as an asset tree', async () => {
  await mkdir(`${root}/share/dominux`)
  assert.equal(await share_has_assets(root), false, 'docs alone leave the embedded assets in charge')
})

await test('a share directory carrying contrib/theme owns the session assets', async () => {
  await mkdir(`${root}/share/dominux/contrib/theme`)
  assert.equal(await share_has_assets(root), true, 'a real asset tree can override the embedded copy')
  await remove(root, { recursive: true })
})
