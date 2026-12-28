// audio auth — Pulse handshake bytes, cookie/uid policy, partials and cookie helpers.

import { test, assert } from 'test:runner'
import {
  COOKIE_LENGTH,
  COMMAND_AUTH,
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

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
const BYTES = (values) => Uint8Array.from(values)
const COOKIE = Uint8Array.from({ length: COOKIE_LENGTH }, (_, index) => index)
const concat = (left, right) => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left)
  out.set(right, left.length)
  return out
}

const handshake_of = (options = {}) =>
  create_server_handshake({
    cookie: COOKIE,
    peer_uid: 1000,
    server_uid: 1000,
    server_version: 35,
    client_index: 7,
    server_cookie: 0x11223344,
    ...options,
  })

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
  assert.ok(new_cookie(() => {
    throw new Error('entropy gone')
  }) instanceof Error)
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
    peer_uid: 1, server_uid: 1, client_cookie: BYTES([1]), server_cookie: BYTES([1]),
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

test('shm and memfd flags negotiate only with capability and protocol version', () => {
  const state = handshake_of({ shm: true, memfd: true })
  const modern = encode_auth_request({ tag: 1, cookie: COOKIE, version: 35, shm: true, memfd: true })
  const result = step_handshake(state, modern)
  assert.ok(result.ok)
  assert.equal(result.state.shm, true)
  assert.equal(result.state.memfd, true)
  assert.equal(
    TO_HEX(result.reply),
    '4c 00 00 00 02 4c 00 00 00 01 4c c0 00 00 23',
  )

  const v31 = step_handshake(state, encode_auth_request({
    tag: 1, cookie: COOKIE, version: 31, shm: true, memfd: true,
  }))
  assert.ok(v31.ok)
  assert.equal(v31.state.shm, false)
  assert.equal(v31.state.memfd, false)
  assert.equal(TO_HEX(v31.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')

  const no_memfd_client = step_handshake(state, encode_auth_request({
    tag: 1, cookie: COOKIE, version: 35, shm: true, memfd: false,
  }))
  assert.ok(no_memfd_client.ok)
  assert.equal(no_memfd_client.state.shm, false)
  assert.equal(no_memfd_client.state.memfd, false)
  assert.equal(TO_HEX(no_memfd_client.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')

  const no_shm_client = step_handshake(state, encode_auth_request({
    tag: 1, cookie: COOKIE, version: 35, shm: false, memfd: true,
  }))
  assert.ok(no_shm_client.ok)
  assert.equal(no_shm_client.state.shm, false)
  assert.equal(no_shm_client.state.memfd, false)

  const v12 = step_handshake(state, encode_auth_request({ tag: 1, cookie: COOKIE, version: 12 }))
  assert.ok(v12.ok)
  assert.equal(v12.state.shm, false)
  assert.equal(v12.state.memfd, false)
  assert.equal(TO_HEX(v12.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')

  const no_server_shm = step_handshake(handshake_of(), modern)
  assert.ok(no_server_shm.ok)
  assert.equal(no_server_shm.state.shm, false)
  assert.equal(no_server_shm.state.memfd, false)
})

test('early memfd registration is accepted during the name phase and malformed ones close', () => {
  const state = handshake_of({ shm: true, memfd: true })
  const auth = step_handshake(state, encode_auth_request({
    tag: 1, cookie: COOKIE, version: 35, shm: true, memfd: true,
  }))
  assert.ok(auth.ok)
  const writer = create_writer()
  writer.u32(103)
  writer.u32(0xffffffff)
  writer.u32(7)
  const registration = writer.bytes()
  const registered = step_handshake(auth.state, registration)
  assert.ok(registered.ok)
  assert.equal(registered.reply, null)
  assert.equal(registered.state.phase, 'name')
  assert.deepEqual(registered.shm_register, { tag: 0xffffffff, shm_id: 7 })
  const named = step_handshake(registered.state, encode_client_name({
    tag: 2, version: 35, proplist: new Map([['application.name', 'paplay']]),
  }))
  assert.ok(named.ok)
  assert.equal(named.state.phase, 'ready')
  const bad_writer = create_writer()
  bad_writer.u32(103)
  bad_writer.u32(0xffffffff)
  const malformed = step_handshake(auth.state, bad_writer.bytes())
  assert.equal(malformed.ok, false)
  assert.equal(malformed.close, true)
})

test('legacy protocol clients send a string client name and get no client index', () => {
  const state = handshake_of()
  const auth = step_handshake(state, encode_auth_request({ tag: 1, cookie: COOKIE, version: 12 }))
  assert.ok(auth.ok)
  assert.equal(auth.state.version, 12)
  const named = step_handshake(auth.state, encode_client_name({ tag: 2, version: 12, name: 'legacy' }))
  assert.ok(named.ok)
  assert.equal(TO_HEX(named.reply), '4c 00 00 00 02 4c 00 00 00 02')
  assert.equal(named.state.phase, 'ready')
  assert.equal(named.state.application_name, 'legacy')
  assert.equal(named.state.proplist, null)
  const null_name = step_handshake(auth.state, encode_client_name({ tag: 3, version: 12, name: null }))
  assert.ok(null_name.ok)
  assert.equal(null_name.state.application_name, null)
})

test('truncated handshake messages report partial without advancing state', () => {
  const state = handshake_of()
  const auth_bytes = encode_auth_request({ tag: 1, cookie: COOKIE })
  for (const length of [0, 1, 4, 20, 275]) {
    const result = step_handshake(state, auth_bytes.slice(0, length))
    assert.equal(result.ok, false)
    assert.equal(result.partial, true)
    assert.equal(result.state, state)
  }
  const auth = step_handshake(state, auth_bytes)
  assert.ok(auth.ok)
  const name_bytes = encode_client_name({ tag: 2, version: 35, proplist: new Map([['k', 'v']]) })
  const partial_name = step_handshake(auth.state, name_bytes.slice(0, name_bytes.length - 1))
  assert.equal(partial_name.partial, true)
  assert.equal(partial_name.state, auth.state)
  assert.ok(step_handshake(auth.state, name_bytes).ok)
})

test('malformed handshake packets close without a reply', () => {
  const state = handshake_of()
  const trailing = concat(encode_auth_request({ tag: 1, cookie: COOKIE }), BYTES([0]))
  const extra = step_handshake(state, trailing)
  assert.equal(extra.ok, false)
  assert.equal(extra.close, true)
  assert.equal(extra.reply, null)
  const wrong_command = step_handshake(state, encode_client_name({ tag: 1, version: 35 }))
  assert.equal(wrong_command.close, true)
  assert.equal(wrong_command.reply, null)

  const writer = create_writer()
  writer.u32(COMMAND_AUTH)
  writer.u32(1)
  writer.u32(35)
  writer.arbitrary(new Uint8Array(255))
  const short_cookie = step_handshake(state, writer.bytes())
  assert.equal(short_cookie.close, true)
  assert.equal(short_cookie.reply, null)

  const auth = step_handshake(state, encode_auth_request({ tag: 1, cookie: COOKIE }))
  const wrong_name = step_handshake(auth.state, encode_auth_request({ tag: 2, cookie: COOKIE }))
  assert.equal(wrong_name.close, true)
  assert.equal(wrong_name.reply, null)
})

test('handshake options and states are validated as Error values', () => {
  assert.ok(create_server_handshake({ cookie: new Uint8Array(10) }) instanceof Error)
  assert.ok(create_server_handshake({ cookie: COOKIE, server_version: 7 }) instanceof Error)
  assert.ok(create_server_handshake({ cookie: COOKIE, server_version: 0x10000 }) instanceof Error)
  assert.ok(create_server_handshake({ cookie: COOKIE, server_uid: -1 }) instanceof Error)
  assert.ok(create_server_handshake({ cookie: COOKIE, peer_uid: 'x' }) instanceof Error)
  assert.ok(create_server_handshake({ cookie: COOKIE, client_index: -1 }) instanceof Error)
  assert.ok(create_server_handshake({ cookie: COOKIE, server_cookie: 2 ** 32 }) instanceof Error)
  assert.ok(create_server_handshake('nope') instanceof Error)
  const invalid = step_handshake('nope', new Uint8Array(0))
  assert.ok(invalid.error instanceof Error)
  assert.equal(invalid.ok, false)
})

test('encode_client_name validates options and proplist input', () => {
  assert.ok(encode_client_name('nope') instanceof Error)
  assert.ok(encode_client_name({ tag: -1 }) instanceof Error)
  assert.ok(encode_client_name({ tag: 1, version: 35, proplist: 'nope' }) instanceof Error)
  assert.ok(encode_client_name({ tag: 1, version: 12, name: 'bad\0name' }) instanceof Error)
})
