// session pam — the PAM environment merge and the generated /etc/pam.d/dominux stack.

import { assert, test } from 'test:runner'
import { pam_file, read_pam_service } from '../tools/cli/pam.js'
import { merge_pam_env, pam_env } from '../tools/session/pam.js'

const TEMPLATE = [
  '#%PAM-1.0',
  '# fallback stack',
  'auth       required   pam_unix.so nullok',
  'account    required   pam_unix.so',
  'password   required   pam_unix.so obscure sha512',
  'session    required   pam_unix.so',
  'session    optional   pam_systemd.so',
  '',
].join('\n')

const map_reader = (files) => async (path) =>
  path.endsWith('/systemd/pam.d/dominux')
    ? TEMPLATE
    : Object.prototype.hasOwnProperty.call(files, path)
    ? files[path]
    : new Error(`ENOENT ${path}`)

await test('pam_env keeps the session id and drops keys the runner owns', () => {
  const merged = pam_env([
    ['XDG_SESSION_ID', '3'],
    ['XDG_RUNTIME_DIR', '/run/user/1000'],
    ['XDG_SEAT', 'seat0'],
    ['XDG_VTNR', '1'],
    ['XDG_SESSION_TYPE', 'x11'],
    ['DISPLAY', ':0'],
    ['DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/user/1000/bus'],
  ])
  assert.deepEqual(merged, { XDG_SESSION_ID: '3' })
})

await test('merge_pam_env adds the pairs without replacing the child environment', () => {
  const child = { set: { XDG_RUNTIME_DIR: '/tmp/runtime', DISPLAY: ':1' }, unset: ['WAYLAND_DISPLAY'] }
  const merged = merge_pam_env(child, [['XDG_SESSION_ID', '3'], ['XDG_RUNTIME_DIR', '/run/user/1000']])
  assert.deepEqual(merged.set, { XDG_RUNTIME_DIR: '/tmp/runtime', DISPLAY: ':1', XDG_SESSION_ID: '3' })
  assert.deepEqual(merged.unset, ['WAYLAND_DISPLAY'])
})

await test('read_pam_service falls back to the explicit stack when common-* files are missing', async () => {
  const text = await read_pam_service({ root: '/host', read: map_reader({}) })
  assert.ok(text.startsWith('#%PAM-1.0\n'))
  assert.ok(text.includes('auth       required   pam_unix.so nullok'))
  assert.ok(text.includes('account    required   pam_unix.so'))
  assert.ok(text.includes('password   required   pam_unix.so obscure sha512'))
  assert.ok(text.includes('session    required   pam_unix.so'))
  assert.equal(text.includes('@include'), false)
  assert.equal(text.includes('# fallback stack'), false)
})

await test('read_pam_service inlines host common-* files, strips comments and expands includes', async () => {
  const root = '/host'
  const files = {
    [pam_file(root, 'common-auth')]: [
      '# common auth',
      'auth [success=1 default=ignore] pam_unix.so nullok',
      'auth requisite pam_deny.so',
      '@include extra-auth',
      '',
    ].join('\n'),
    [pam_file(root, 'common-account')]: [
      '# common account',
      'account required pam_unix.so',
      'include missing-account',
      '',
    ].join('\n'),
    [pam_file(root, 'common-password')]: 'password required pam_unix.so obscure yescrypt\n',
    [pam_file(root, 'common-session')]: [
      '# common session',
      'session required pam_unix.so',
      'session optional pam_systemd.so',
      '',
    ].join('\n'),
    [pam_file(root, 'extra-auth')]: '# extra\nauth optional pam_extra.so\n',
  }
  const text = await read_pam_service({ root, read: map_reader(files) })
  assert.ok(text.startsWith('#%PAM-1.0\n'))
  assert.ok(text.includes('auth [success=1 default=ignore] pam_unix.so nullok'))
  assert.ok(text.includes('auth optional pam_extra.so'))
  assert.ok(text.includes('account required pam_unix.so'))
  assert.ok(text.includes('password required pam_unix.so obscure yescrypt'))
  assert.ok(text.includes('session optional pam_systemd.so'))
  assert.equal(text.includes('@include'), false)
  assert.equal(text.includes('include '), false)
  assert.equal(text.includes('# common'), false)
  assert.equal(text.includes('pam_deny.so'), true)
})

await test('read_pam_service fills only the missing common-* types from the fallback', async () => {
  const root = '/host'
  const files = {
    [pam_file(root, 'common-auth')]: 'auth required pam_unix.so\n',
  }
  const text = await read_pam_service({ root, read: map_reader(files) })
  assert.ok(text.includes('auth required pam_unix.so'))
  assert.ok(text.includes('account    required   pam_unix.so'))
  assert.ok(text.includes('session    optional   pam_systemd.so'))
})

await test('read_pam_service reports a missing source template', async () => {
  const read = async (path) => new Error(`ENOENT ${path}`)
  const result = await read_pam_service({ root: '/host', read })
  assert.ok(result instanceof Error)
  assert.ok(result.message.includes('missing'))
})
