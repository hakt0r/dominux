// update-links — move, symlink_atomic and instantiate report rejected renames
// with the real reason, roll back a failed link swap, and never clobber a user
// bin link when a system prefix is updated through sudo.

import { assert, test } from 'test:runner'
import { mkdir, remove, stat, writeFile } from 'rt:io'
import { run as spawn, run_trimmed } from '../tools/cli/exec.js'
import { bin_link_applies, instantiate, symlink_atomic } from '../tools/cli/layout.js'
import { move } from '../tools/cli/update.js'

let serial = 0
const temp_dir = async () => {
  const dir = `/tmp/dominux-update-links-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}
const the_error = (error) => error
const encoder = new TextEncoder()
const read_link = (path) => run_trimmed(['readlink', path])
const link = async (target, path) => {
  const result = await spawn(['ln', '-s', target, path])
  assert.equal(result.success, true)
}

await test('move reports a rejected rename as an Error instead of false success', async () => {
  const dir = await temp_dir()
  try {
    await writeFile(`${dir}/from`, encoder.encode('x'))
    const result = await move(`${dir}/from`, `${dir}/missing/target`)
    assert.ok(result instanceof Error)
    assert.ok(result.message.includes(`${dir}/from`))
    assert.ok(result.message.includes(`${dir}/missing/target`))
    assert.ok(/No such file|ENOENT/.test(result.message))
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('symlink_atomic reports a rejected rename over a directory', async () => {
  const dir = await temp_dir()
  try {
    await mkdir(`${dir}/link`)
    await writeFile(`${dir}/link/child`, encoder.encode('x'))
    const result = await symlink_atomic('versions/1.0', `${dir}/link`)
    assert.ok(result instanceof Error)
    assert.ok(result.message.includes(`${dir}/link`))
    const info = await stat(`${dir}/link`).catch(the_error)
    assert.equal(info.is_dir, true)
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('symlink_atomic names the link and reason when ln fails', async () => {
  const no_ln = async () => ({ success: false, code: 1, stderr: 'ln: Permission denied' })
  const result = await symlink_atomic('versions/1.0', '/opt/dominux/current', { run: no_ln })
  assert.ok(result instanceof Error)
  assert.ok(result.message.includes('/opt/dominux/current'))
  assert.ok(result.message.includes('Permission denied'))
})

await test('a failed instantiate does not report success and leaves the old current link intact', async () => {
  const dir = await temp_dir()
  const prefix = `${dir}/prefix`
  try {
    await mkdir(`${prefix}/versions/old`)
    await link('versions/old', `${prefix}/current`)
    const no_ln = async () => ({ success: false, code: 1, stderr: 'ln: Permission denied' })
    const result = await instantiate(prefix, 'new', { home: '', run: no_ln })
    assert.ok(result instanceof Error)
    assert.ok(result.message.includes(`${prefix}/current`))
    assert.equal(await read_link(`${prefix}/current`), 'versions/old')
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('a failed bin link restores the previous current link', async () => {
  const dir = await temp_dir()
  const home = `${dir}/home`
  const prefix = `${home}/prefix`
  try {
    await mkdir(`${prefix}/versions/old`)
    await mkdir(`${prefix}/versions/new`)
    await link('versions/old', `${prefix}/current`)
    await writeFile(`${home}/.local`, encoder.encode('not a directory'))
    const result = await instantiate(prefix, 'new', { home })
    assert.ok(result instanceof Error)
    assert.ok(result.message.includes(`${home}/.local/bin/dominux`))
    assert.equal(await read_link(`${prefix}/current`), 'versions/old')
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})

await test('bin links belong only to user installs under HOME', async () => {
  assert.equal(bin_link_applies('/opt/dominux', '/home/user1'), false)
  assert.equal(bin_link_applies('/opt/dominux', '/root'), false)
  assert.equal(bin_link_applies('/home/user1/.local/share/dominux', '/home/user1'), true)
  assert.equal(bin_link_applies('/root/.local/share/dominux', '/root'), true)
  const dir = await temp_dir()
  const prefix = `${dir}/opt-dom`
  try {
    await mkdir(`${prefix}/versions/1.0`)
    const sudo_home = await instantiate(prefix, '1.0', { home: '/root' })
    assert.equal(sudo_home, null)
    assert.equal(await read_link(`${prefix}/current`), 'versions/1.0')
    const user_home = `${dir}/user-home`
    const user_prefix = `${user_home}/.local/share/dominux`
    await mkdir(`${user_prefix}/versions/1.0`)
    const user = await instantiate(user_prefix, '1.0', { home: user_home })
    assert.equal(user, null)
    assert.equal(await read_link(`${user_prefix}/current`), 'versions/1.0')
    assert.equal(
      await read_link(`${user_home}/.local/bin/dominux`),
      `${user_prefix}/current/bin/dominux`,
    )
  } finally {
    await remove(dir, { recursive: true }).catch(the_error)
  }
})
