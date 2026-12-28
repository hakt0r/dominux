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

  const v31 = step_handshake(
    state,
    encode_auth_request({
      tag: 1,
      cookie: COOKIE,
      version: 31,
      shm: true,
      memfd: true,
    }),
  )
  assert.ok(v31.ok)
  assert.equal(v31.state.shm, false)
  assert.equal(v31.state.memfd, false)
  assert.equal(TO_HEX(v31.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')

  const no_memfd_client = step_handshake(
    state,
    encode_auth_request({
      tag: 1,
      cookie: COOKIE,
      version: 35,
      shm: true,
      memfd: false,
    }),
  )
  assert.ok(no_memfd_client.ok)
  assert.equal(no_memfd_client.state.shm, false)
  assert.equal(no_memfd_client.state.memfd, false)
  assert.equal(TO_HEX(no_memfd_client.reply), '4c 00 00 00 02 4c 00 00 00 01 4c 00 00 00 23')

  const no_shm_client = step_handshake(
    state,
    encode_auth_request({
      tag: 1,
      cookie: COOKIE,
      version: 35,
      shm: false,
      memfd: true,
    }),
  )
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
  const auth = step_handshake(
    state,
    encode_auth_request({
      tag: 1,
      cookie: COOKIE,
      version: 35,
      shm: true,
      memfd: true,
    }),
  )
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
  const named = step_handshake(
    registered.state,
    encode_client_name({
      tag: 2,
      version: 35,
      proplist: new Map([['application.name', 'paplay']]),
    }),
  )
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
