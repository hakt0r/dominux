import { assert, test } from 'test:runner'
import { build_env } from '../tools/session/env.js'
import { session_environment } from '../tools/dm/greeter.js'
import { seat_descriptor } from '../tools/dm/seat.js'

const user = { name: 'alice', uid: 1000, gid: 1000, home: '/home/alice', shell: '/bin/bash' }
const seat = (session) =>
  seat_descriptor({ flags: { seat: 'seat1', display: 2, vt: 2, vtMode: 'seat', session } })

await test('the DM session environment exports the private session bus for a bus profile', () => {
  const env = session_environment(user, 2, null, seat('dominux'))
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, 'unix:path=/run/user/1000/dominux/sessions/dominux-seat1-2/bus')
  assert.equal(env.XDG_RUNTIME_DIR, '/run/user/1000')
  assert.equal(env.DISPLAY, ':2')
})

await test('a profile without a session bus does not get a private address', () => {
  const env = session_environment(user, 2, null, seat('minimal'))
  assert.equal(env.DBUS_SESSION_BUS_ADDRESS, undefined)
  assert.equal(session_environment(user, 2, null, seat('bare')).DBUS_SESSION_BUS_ADDRESS, undefined)
})

await test('build_env can unset a stale bus address without dropping the standard unset table', () => {
  const env = build_env({
    display: 1,
    runtime: '/run/user/1000/dominux/sessions/dominux-seat0-1',
    socket: '/run/user/1000/dominux/sessions/dominux-seat0-1/i3/ipc-socket',
    extra_unset: ['DBUS_SESSION_BUS_ADDRESS'],
  })
  assert.ok(env.unset.includes('DBUS_SESSION_BUS_ADDRESS'))
  assert.ok(env.unset.includes('WAYLAND_DISPLAY'))
  assert.equal(new Set(env.unset).size, env.unset.length)
})
