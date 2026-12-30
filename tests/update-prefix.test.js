import { assert, test } from 'test:runner'
import { dm_prefix_of, install_prefix_of, versioned_prefix } from '../tools/cli/layout.js'

await test('versioned_prefix resolves a versioned executable back to its install prefix', () => {
  assert.equal(versioned_prefix('/opt/dominux/versions/0.12.2/bin/dominux'), '/opt/dominux')
  assert.equal(
    versioned_prefix('/home/user1/.local/share/dominux/versions/0.12.2/bin/dominux'),
    '/home/user1/.local/share/dominux',
  )
  assert.equal(versioned_prefix('/usr/bin/jsrex'), null)
  assert.equal(versioned_prefix('/opt/dominux/current/bin/dominux'), null)
})

await test('install_prefix_of keeps an explicit prefix', async () => {
  assert.equal(await install_prefix_of({ prefix: '/opt/dominux' }), '/opt/dominux')
})

await test('dm_prefix_of reads the prefix from a rendered dominux-dm unit', () => {
  const unit = '[Service]\nExecStart=/opt/dominux/current/bin/dominux dm greeter\n'
  assert.equal(dm_prefix_of(unit), '/opt/dominux')
  const user = 'ExecStart=/home/user1/.local/share/dominux/current/bin/dominux dm greeter\n'
  assert.equal(dm_prefix_of(user), '/home/user1/.local/share/dominux')
  assert.equal(dm_prefix_of('ExecStart=/usr/bin/other greeter\n'), null)
  assert.equal(dm_prefix_of(''), null)
})
