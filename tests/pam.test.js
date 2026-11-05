// session pam — the PAM environment merge, without opening a real session.

import { test, assert } from 'test:runner'
import { merge_pam_env, pam_env } from '../tools/session/pam.js'

await test('pam_env keeps the session id and drops keys the runner owns', () => {
  const merged = pam_env([
    ['XDG_SESSION_ID', '3'],
    ['XDG_RUNTIME_DIR', '/run/user/1000'],
    ['XDG_SEAT', 'seat0'],
    ['XDG_VTNR', '1'],
    ['XDG_SESSION_TYPE', 'x11'],
    ['DISPLAY', ':0'],
  ])
  assert.deepEqual(merged, { XDG_SESSION_ID: '3' })
})

await test('merge_pam_env adds the pairs without replacing the child environment', () => {
  const child = { set: { XDG_RUNTIME_DIR: '/tmp/runtime', DISPLAY: ':1' }, unset: ['WAYLAND_DISPLAY'] }
  const merged = merge_pam_env(child, [['XDG_SESSION_ID', '3'], ['XDG_RUNTIME_DIR', '/run/user/1000']])
  assert.deepEqual(merged.set, { XDG_RUNTIME_DIR: '/tmp/runtime', DISPLAY: ':1', XDG_SESSION_ID: '3' })
  assert.deepEqual(merged.unset, ['WAYLAND_DISPLAY'])
})
