// audio auth — Pulse handshake bytes, cookie/uid policy, partials and cookie helpers.
import { assert, test } from 'test:runner'
import {
  COMMAND_AUTH,
  COOKIE_LENGTH,
  ERROR_VERSION,
  PROTOCOL_FLAG_MEMFD,
  PROTOCOL_FLAG_SHM,
  PROTOCOL_VERSION,
} from '../src/audio/pulse/constants.js'
import {
  authorize_peer,
  constant_time_equal,
  cookie_path,
  cookie_plan,
  create_server_handshake,
  encode_auth_reply,
  encode_auth_request,
  encode_client_name,
  encode_error_reply,
  new_cookie,
  pack_version,
  parse_auth_request,
  random_server_cookie,
  step_handshake,
  unpack_version,
} from '../src/audio/pulse/auth.js'
import { plist_get_string } from '../src/audio/pulse/proplist.js'
import { create_writer } from '../src/audio/pulse/tagstruct.js'
import { BYTES, concat, COOKIE, handshake_of, TO_HEX } from './audio-auth-helpers.js'
test('constant_time_equal compares bytes and lengths', () => {
  assert.ok(constant_time_equal(BYTES([1, 2, 3]), BYTES([1, 2, 3])))
  assert.ok(!constant_time_equal(BYTES([1, 2, 3]), BYTES([1, 2, 4])))
  assert.ok(!constant_time_equal(BYTES([1, 2]), BYTES([1, 2, 0])))
  assert.ok(!constant_time_equal(null, BYTES([])))
  assert.ok(constant_time_equal(new Uint8Array(0), new Uint8Array(0)))
})
test('version flags pack and unpack with version thresholds', () => {
  assert.equal(pack_version(35), 35)
  assert.equal(pack_version(35, { shm: true, memfd: true }), 0xc0000023)
  assert.ok(pack_version(-1) instanceof Error)
  assert.ok(pack_version(0x10000) instanceof Error)
  assert.deepEqual(unpack_version(0xc0000023), { version: 35, shm: true, memfd: true })
  assert.deepEqual(unpack_version(0x8000000c), { version: 12, shm: false, memfd: false })
  assert.deepEqual(unpack_version(0x4000001e), { version: 30, shm: false, memfd: false })
  assert.deepEqual(unpack_version(0x4000001f), { version: 31, shm: false, memfd: true })
  assert.deepEqual(unpack_version(PROTOCOL_VERSION), { version: 35, shm: false, memfd: false })
  assert.ok(unpack_version(-1) instanceof Error)
  assert.ok(unpack_version('35') instanceof Error)
})
test('cookie_path follows PULSE_COOKIE, XDG_CONFIG_HOME and HOME', () => {
  const env = { PULSE_COOKIE: '/run/pulse.cookie', XDG_CONFIG_HOME: '/x', HOME: '/h' }
  assert.equal(cookie_path(env), '/run/pulse.cookie')
  assert.equal(cookie_path({ XDG_CONFIG_HOME: '/x/', HOME: '/h' }), '/x/pulse/cookie')
  assert.equal(cookie_path({ HOME: '/h/' }), '/h/.config/pulse/cookie')
  assert.ok(cookie_path({}) instanceof Error)
  assert.ok(cookie_path(null) instanceof Error)
})
test('cookie_plan creates missing cookies and never overwrites existing ones', () => {
  assert.deepEqual(cookie_plan({ env: { HOME: '/h' } }), {
    path: '/h/.config/pulse/cookie',
    create: true,
    length: COOKIE_LENGTH,
    mode: 0o600,
  })
  assert.deepEqual(cookie_plan({ env: { HOME: '/h' }, exists: true, length: COOKIE_LENGTH }), {
    path: '/h/.config/pulse/cookie',
    create: false,
    length: COOKIE_LENGTH,
    mode: 0o600,
  })
  assert.ok(cookie_plan({ env: { HOME: '/h' }, exists: true, length: 10 }) instanceof Error)
  assert.ok(cookie_plan({ env: {} }) instanceof Error)
})
test('new_cookie and random_server_cookie use the injected random source', () => {
  const random = (count) => Uint8Array.from({ length: count }, (_, index) => index)
  const cookie = new_cookie(random)
  assert.ok(cookie instanceof Uint8Array)
  assert.equal(cookie.length, COOKIE_LENGTH)
  assert.equal(cookie[0], 0)
  assert.equal(cookie[255], 255)
  assert.ok(new_cookie(() => new Uint8Array(10)) instanceof Error)
  assert.ok(new_cookie(() => [1, 2]) instanceof Error)
  assert.ok(
    new_cookie(() => {
      throw new Error('entropy gone')
    }) instanceof Error,
  )
  assert.ok(new_cookie(null) instanceof Error)
  assert.equal(random_server_cookie(() => BYTES([0x11, 0x22, 0x33, 0x44])), 0x11223344)
  assert.ok(random_server_cookie(() => new Uint8Array(3)) instanceof Error)
})
test('auth request golden bytes carry command, tag, version and 256-byte cookie', () => {
  const bytes = encode_auth_request({ tag: 1, cookie: COOKIE, version: 35 })
  assert.equal(bytes.length, 276)
  assert.equal(TO_HEX(bytes.slice(0, 20)), '4c 00 00 00 08 4c 00 00 00 01 4c 00 00 00 23 78 00 00 01 00')
  assert.deepEqual(bytes.slice(20), COOKIE)
  const parsed = parse_auth_request(bytes)
  assert.ok(parsed.ok)
  assert.equal(parsed.value.tag, 1)
  assert.equal(parsed.value.version, 35)
  assert.equal(parsed.value.shm, false)
  assert.equal(parsed.value.memfd, false)
  assert.deepEqual(parsed.value.cookie, COOKIE)
  assert.ok(encode_auth_request({ tag: 1, cookie: BYTES([1, 2]) }) instanceof Error)
  assert.ok(encode_auth_request({ tag: -1, cookie: COOKIE }) instanceof Error)
  assert.ok(encode_auth_request({ tag: 1, cookie: COOKIE, version: -1 }) instanceof Error)
  assert.equal(TO_HEX(encode_auth_reply({ tag: 2, version: 35 })), '4c 00 00 00 02 4c 00 00 00 02 4c 00 00 00 23')
  assert.equal(
    TO_HEX(encode_error_reply(9, ERROR_VERSION)),
    '4c 00 00 00 00 4c 00 00 00 09 4c 00 00 00 11',
  )
})
test('server handshake accepts matching uid and cookie, then names the client', () => {
  const state = handshake_of()
  assert.equal(state.phase, 'auth')
  assert.equal(state.server_cookie, 0x11223344)
  const auth = step_handshake(state, encode_auth_request({ tag: 1, cookie: COOKIE }))
  assert.ok(auth.ok)
  assert.equal(TO_HEX(auth.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')
  assert.equal(auth.state.phase, 'name')
  assert.equal(auth.state.version, 35)
  assert.equal(auth.state.raw_version, 35)
  assert.equal(auth.state.authorized, true)
  assert.equal(auth.state.shm, false)
  assert.equal(auth.state.memfd, false)
  assert.equal(auth.state.server_cookie, 0x11223344)

  const props = new Map([['application.name', 'paplay']])
  const named = step_handshake(auth.state, encode_client_name({ tag: 2, version: 35, proplist: props }))
  assert.ok(named.ok)
  assert.equal(TO_HEX(named.reply), '4c 00 00 00 02 4c 00 00 00 02 4c 00 00 00 07')
  assert.equal(named.state.phase, 'ready')
  assert.equal(plist_get_string(named.state.proplist, 'application.name'), 'paplay')
  assert.equal(named.state.application_name, null)
  const again = step_handshake(named.state, encode_auth_request({ tag: 3, cookie: COOKIE }))
  assert.ok(!again.ok)
  assert.ok(again.error instanceof Error)
  assert.equal(again.close, false)
})
test('denial closes without a reply for bad cookie or bad uid', () => {
  const bad_cookie = COOKIE.slice()
  bad_cookie[255] ^= 0xff
  const state = handshake_of()
  const wrong_cookie = step_handshake(state, encode_auth_request({ tag: 4, cookie: bad_cookie }))
  assert.equal(wrong_cookie.ok, false)
  assert.equal(wrong_cookie.close, true)
  assert.equal(wrong_cookie.denied, true)
  assert.equal(wrong_cookie.reply, null)
  assert.equal(wrong_cookie.state.phase, 'closed')
  assert.ok(wrong_cookie.error instanceof Error)
  const wrong_uid = step_handshake(handshake_of({ peer_uid: 1001 }), encode_auth_request({ tag: 5, cookie: COOKIE }))
  assert.equal(wrong_uid.denied, true)
  assert.equal(wrong_uid.reply, null)
  const missing_uid = step_handshake(handshake_of({ peer_uid: null }), encode_auth_request({ tag: 6, cookie: COOKIE }))
  assert.equal(missing_uid.denied, true)
  assert.ok(authorize_peer({
    peer_uid: 1,
    server_uid: 1,
    client_cookie: BYTES([1]),
    server_cookie: BYTES([1]),
  }))
  assert.ok(!authorize_peer({ peer_uid: 1, server_uid: 2, client_cookie: BYTES([1]), server_cookie: BYTES([1]) }))
})
test('anonymous mode skips uid and cookie checks but still enforces shm same-uid', () => {
  const state = handshake_of({ anonymous: true, peer_uid: 1001 })
  const bytes = encode_auth_request({
    tag: 1,
    cookie: new Uint8Array(COOKIE_LENGTH),
    shm: true,
    memfd: true,
  })
  const result = step_handshake(state, bytes)
  assert.ok(result.ok)
  assert.equal(result.state.authorized, true)
  assert.equal(result.state.shm, false)
  assert.equal(result.state.memfd, false)
  assert.equal(TO_HEX(result.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')
})
test('old protocol versions get a VERSION error reply and close', () => {
  const old = encode_auth_request({ tag: 8, cookie: COOKIE, version: 7 })
  const result = step_handshake(handshake_of(), old)
  assert.equal(result.ok, false)
  assert.equal(result.close, true)
  assert.equal(result.error_code, ERROR_VERSION)
  assert.equal(TO_HEX(result.reply), '4c 00 00 00 00 4c 00 00 00 08 4c 00 00 00 11')
  assert.equal(result.state.phase, 'closed')
})
