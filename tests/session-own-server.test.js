import { assert, test } from 'test:runner'
import { seat_env_values, seat_hook, seat_server_args, seat_server_env } from '../tools/session/seat.js'
import { server_options } from '../tools/session/server.js'

const environment = {
  DOMINUX_SEAT: 'seat1',
  DOMINUX_SEAT_CARDS: '/dev/dri/card1',
  DOMINUX_SEAT_OUTPUTS: 'HDMI-A-1',
  DOMINUX_SEAT_INPUTS: '/dev/input/event1,Keyboard B',
  DOMINUX_SEAT_AUTH_DIR: '/run/dominux/seats/seat1/auth',
  DOMINUX_DISPLAY: '/run/dominux/seats/seat1/display.json',
  XDG_VTNR: '2',
  DOMINUX_VT_MODE: 'seat',
  DOMINUX_VT_ACTIVATE: '0',
  DOMINUX_LEASE_FD: '9',
  DOMINUX_LEASE_SOCKET: '/run/dominux/seatd.sock',
  DOMINUX_SEAT_LEASE: '1',
  DOMINUX_SESSION_ID: 'dominux-seat1-2',
  XAUTHORITY: '/run/dominux/seats/seat1/auth/user-abc',
}

await test('the seat hook merges DM environment and explicit session flags', () => {
  const hook = seat_hook({ ownServer: true, park: true }, environment)
  assert.equal(hook.seat, 'seat1')
  assert.deepEqual(hook.cards, ['/dev/dri/card1'])
  assert.deepEqual(hook.outputs, ['HDMI-A-1'])
  assert.deepEqual(hook.inputs, ['/dev/input/event1', 'Keyboard B'])
  assert.equal(hook.vt, 2)
  assert.equal(hook.vtMode, 'seat')
  assert.equal(hook.autoActivate, false)
  assert.equal(hook.authFile, '/run/dominux/seats/seat1/auth/user-abc')
  assert.equal(hook.authDir, '/run/dominux/seats/seat1/auth')
  assert.equal(hook.leaseFd, 9)
  assert.equal(hook.leaseSocket, '/run/dominux/seatd.sock')
  assert.equal(hook.leaseRequested, true)
  assert.equal(hook.ownServer, true)
  assert.equal(hook.fastSwitch, true)
  assert.equal(hook.sessionId, 'dominux-seat1-2')

  const override = seat_hook({
    seat: 'seat7',
    cards: '/dev/dri/card7,/dev/dri/card8',
    output: 'DP-1',
    input: '/dev/input/event7',
    vt: 'none',
    vtMode: 'none',
    leaseFd: 4,
    ownServer: true,
  }, environment)
  assert.equal(override.seat, 'seat7')
  assert.deepEqual(override.cards, ['/dev/dri/card7', '/dev/dri/card8'])
  assert.deepEqual(override.outputs, ['DP-1'])
  assert.deepEqual(override.inputs, ['/dev/input/event7'])
  assert.equal(override.vt, null)
  assert.equal(override.vtMode, 'none')
  assert.equal(override.leaseFd, 4)

  assert.equal(seat_hook({}, {}).ownServer, false)
  assert.equal(seat_hook({}, { DOMINUX_OWN_SERVER: '1' }).ownServer, true)
  assert.equal(seat_hook({}, { DOMINUX_FAST_SWITCH: '1' }).fastSwitch, true)
  assert.deepEqual(
    seat_env_values(() => 'v'),
    Object.fromEntries(Object.keys(seat_env_values((key) => key)).map((key) => [key, 'v'])),
  )
})

await test('seat hook flags become explicit server argv and environment', () => {
  const hook = seat_hook({ ownServer: true }, environment)
  assert.deepEqual(seat_server_args(hook), [
    '-seat',
    'seat1',
    '-cards',
    '/dev/dri/card1',
    '-outputs',
    'HDMI-A-1',
    '-input',
    '/dev/input/event1,Keyboard B',
    '-vt',
    '2',
    '-vt-mode',
    'seat',
    '-no-auto-activate',
    '-auth',
    '/run/dominux/seats/seat1/auth/user-abc',
    '-auth-dir',
    '/run/dominux/seats/seat1/auth',
    '-display-file',
    '/run/dominux/seats/seat1/display.json',
    '-lease-fd',
    '9',
    '-lease-socket',
    '/run/dominux/seatd.sock',
    '-lease',
  ])
  const env = seat_server_env(hook)
  assert.equal(env.DOMINUX_SEAT, 'seat1')
  assert.equal(env.XDG_SEAT, 'seat1')
  assert.equal(env.DOMINUX_SEAT_CARDS, '/dev/dri/card1')
  assert.equal(env.DOMINUX_SEAT_OUTPUTS, 'HDMI-A-1')
  assert.equal(env.DOMINUX_SEAT_INPUTS, '/dev/input/event1,Keyboard B')
  assert.equal(env.XDG_VTNR, '2')
  assert.equal(env.DOMINUX_VT_MODE, 'seat')
  assert.equal(env.DOMINUX_VT_ACTIVATE, '0')
  assert.equal(env.DOMINUX_LEASE_FD, '9')
  assert.equal(env.DOMINUX_LEASE_SOCKET, '/run/dominux/seatd.sock')
  assert.equal(env.DOMINUX_SEAT_LEASE, '1')
  assert.equal(env.XAUTHORITY, '/run/dominux/seats/seat1/auth/user-abc')
  assert.equal(env.DOMINUX_SESSION_ID, 'dominux-seat1-2')
})

await test('--own-server server options disable noauth only when an auth file is supplied', () => {
  const hook = seat_hook({ ownServer: true }, environment)
  const with_auth = server_options({ noauth: false, nested: false, refresh: null }, hook)
  assert.equal(with_auth.includes('-noauth'), false)
  assert.deepEqual(with_auth.slice(0, 2), ['-seat', 'seat1'])
  assert.ok(with_auth.includes('-lease-fd'))
  assert.ok(with_auth.indexOf('-lease-fd') < with_auth.indexOf('9'))

  const standalone = server_options({ noauth: true, nested: true, refresh: 60 }, null)
  assert.deepEqual(standalone, ['-noauth', '-nested', '-refresh', '60'])
})
