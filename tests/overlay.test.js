// overlay — the control path reports off/stale overlay state cleanly.

import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { overlay_start, overlay_status, overlay_stop } from '../src/overlay/control.js'
import { write_snapshot } from '../src/inspect/snapshot.js'

const the_error = (error) => error
const temp_dir = async () => {
  const dir = `/tmp/dominux-overlay-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(dir)
  return dir
}

await test('overlay status reports off without a snapshot', async () => {
  const dir = await temp_dir()
  try {
    assert.deepEqual(await overlay_status({ base: dir }), { running: false, pid: null })
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('overlay stop removes a stale overlay snapshot', async () => {
  const dir = await temp_dir()
  try {
    await write_snapshot(dir, 'inspect-overlay.json', {
      schema: 1,
      kind: 'overlay',
      pid: 999999,
      display: ':1',
      updatedAt: Date.now(),
    })
    const stopped = await overlay_stop({ base: dir })
    assert.equal(stopped.running, false)
    assert.deepEqual(await overlay_status({ base: dir }), { running: false, pid: null })
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('overlay start reports an error when no executable can be spawned', async () => {
  const dir = await temp_dir()
  try {
    const result = await overlay_start({ base: dir, exe: '', display: ':1' })
    assert.equal(result.running, false)
    assert.ok(result.error.includes('executable'))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})
