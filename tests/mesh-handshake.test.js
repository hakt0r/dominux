import { assert, test } from 'test:runner'
import { auth, challenge, error_message, hello, parse_message, welcome } from '../src/mesh/protocol.js'
import { from_hex, hmac_sha256, hmac_sha256_hex, hmac_verify, timing_safe_equal, to_hex } from '../src/mesh/hmac.js'
import {
  auth_proof,
  challenge_proof,
  create_handshake,
  receive_handshake,
  start_handshake,
  transcript,
} from '../src/mesh/handshake.js'
import { run_handshake, sequence_random, server_hello, TOKEN } from './mesh-handshake-helpers.js'
await test('HMAC-SHA256 matches RFC 4231 test vectors', async () => {
  const vectors = [
    [new Uint8Array(20).fill(0x0b), 'Hi There', 'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7'],
    ['Jefe', 'what do ya want for nothing?', '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843'],
    [
      new Uint8Array(131).fill(0xaa),
      'Test Using Larger Than Block-Size Key - Hash Key First',
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    ],
  ]
  for (const [key, data, expected] of vectors) {
    const mac = await hmac_sha256(key, data)
    assert.ok(!(mac instanceof Error))
    assert.equal(to_hex(mac), expected)
    assert.equal(await hmac_sha256_hex(key, data), expected)
    assert.equal(await hmac_verify(key, data, expected), true)
    assert.equal(await hmac_verify(key, `${data}!`, expected), false)
  }
  assert.equal(from_hex('zz'), null)
  assert.equal(from_hex('0'), null)
  assert.equal(timing_safe_equal('abcd', 'abcd'), true)
  assert.equal(timing_safe_equal('abcd', 'abce'), false)
  assert.equal(timing_safe_equal('abcd', 'abc'), false)
  assert.ok((await hmac_sha256('k', 'd', {})) instanceof Error)
})
await test('a full challenge-response handshake negotiates capabilities', async () => {
  const result = await run_handshake()
  assert.ok(result.start.ok)
  assert.ok(result.start.send.type === 1)
  assert.equal(result.start.send.metadata.nonce, 'client-nonce-1')
  assert.ok(result.challenge_out.ok)
  assert.equal(result.challenge_out.send.metadata.nonce, 'server-nonce-1')
  assert.ok(/^[0-9a-f]{64}$/.test(result.challenge_out.send.metadata.proof))
  assert.ok(result.auth_out.ok)
  assert.equal(result.auth_out.send.metadata.nonce, 'server-nonce-1')
  assert.ok(result.welcome_out.ok)
  assert.equal(result.welcome_out.done, true)
  assert.equal(result.welcome_out.send.type, 4)
  assert.equal(result.welcome_out.send.metadata.id, 'laptop')
  assert.equal(result.welcome_out.send.metadata.display, ':2')
  assert.deepEqual(result.welcome_out.send.metadata.caps, ['dirty', 'clipboard'])
  assert.ok(result.finished.ok)
  assert.equal(result.finished.done, true)
  assert.equal(result.finished.send, null)
  assert.equal(result.finished.caps[0], 'dirty')
  assert.deepEqual(result.finished.caps, ['dirty', 'clipboard'])
  assert.equal(result.finished.session.local.id, 'desktop-a')
  assert.equal(result.finished.session.peer.id, 'laptop')
  assert.equal(result.welcome_out.session.local.id, 'laptop')
  assert.equal(result.welcome_out.session.peer.id, 'desktop-a')
  assert.equal(result.finished.session.clientNonce, 'client-nonce-1')
  assert.equal(result.finished.session.serverNonce, 'server-nonce-1')
  assert.equal(result.client.done, true)
  assert.equal(result.server.done, true)
  assert.equal(result.client.phase, 'done')
  assert.equal(result.server.phase, 'done')
})
await test('the proofs bind both nonces, ids and the protocol version', async () => {
  const fields = {
    proto: 1,
    clientId: 'desktop-a',
    display: ':1',
    clientNonce: 'client-nonce-1',
    serverNonce: 'server-nonce-1',
  }
  assert.equal(
    transcript(fields),
    JSON.stringify(['dominux-mesh', 1, 'desktop-a', ':1', 'client-nonce-1', 'server-nonce-1']),
  )
  const challenge_hex = await challenge_proof(TOKEN, fields)
  const auth_hex = await auth_proof(TOKEN, fields)
  assert.equal(await challenge_proof(TOKEN, fields), challenge_hex)
  assert.equal(await auth_proof(TOKEN, fields), auth_hex)
  assert.notEqual(challenge_hex, auth_hex)
  const changed = await auth_proof(TOKEN, { ...fields, display: ':2' })
  assert.notEqual(auth_hex, changed)
})
await test('a bad token is rejected during the challenge and during auth', async () => {
  const client = create_handshake({
    role: 'client',
    id: 'desktop-a',
    display: ':1',
    token: 'wrong-token',
    random: sequence_random('client-nonce-1'),
  })
  const server = create_handshake({
    role: 'server',
    id: 'laptop',
    display: ':2',
    token: TOKEN,
    random: sequence_random('server-nonce-1'),
  })
  const start = start_handshake(client)
  const challenged = await receive_handshake(server, start.send)
  assert.ok(challenged.ok)
  const rejected = await receive_handshake(client, challenged.send)
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('challenge proof rejected'))

  const server2 = create_handshake({
    role: 'server',
    id: 'laptop',
    display: ':2',
    token: TOKEN,
    random: sequence_random('server-nonce-1'),
  })
  const hello_out = server_hello('client-nonce-1')
  const challenged2 = await receive_handshake(server2, hello_out)
  assert.ok(challenged2.ok)
  const fields = {
    proto: 1,
    clientId: 'desktop-a',
    display: ':1',
    clientNonce: 'client-nonce-1',
    serverNonce: 'server-nonce-1',
  }
  const bad_proof = await auth_proof('wrong-token', fields)
  const rejected_auth = await receive_handshake(server2, auth({ nonce: 'server-nonce-1', proof: bad_proof }))
  assert.equal(rejected_auth.ok, false)
  assert.ok(rejected_auth.errors[0].includes('auth proof rejected'))
})
await test('version mismatches are rejected by both sides', async () => {
  const server = create_handshake({
    role: 'server',
    id: 'laptop',
    display: ':2',
    token: TOKEN,
    random: sequence_random('server-nonce-1'),
  })
  const bad_hello = server_hello('client-nonce-1', { proto: 2 })
  assert.ok(parse_message(bad_hello).ok)
  const rejected = await receive_handshake(server, bad_hello)
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('unsupported protocol version 2'))

  const client = create_handshake({
    role: 'client',
    id: 'desktop-a',
    display: ':1',
    token: TOKEN,
    random: sequence_random('client-nonce-1'),
  })
  start_handshake(client)
  const fields = {
    proto: 1,
    clientId: 'desktop-a',
    display: ':1',
    clientNonce: 'client-nonce-1',
    serverNonce: 'server-nonce-1',
  }
  const challenge_out = await receive_handshake(
    client,
    challenge({
      nonce: 'server-nonce-1',
      proof: await challenge_proof(TOKEN, fields),
    }),
  )
  assert.ok(challenge_out.ok)
  const bad_welcome = welcome({ proto: 2, id: 'laptop', display: ':2', caps: [] })
  const rejected_welcome = await receive_handshake(client, bad_welcome)
  assert.equal(rejected_welcome.ok, false)
  assert.ok(rejected_welcome.errors[0].includes('unsupported protocol version 2'))
})
await test('server nonces are checked for replay and reflection', async () => {
  const seen = new Set()
  const token = TOKEN
  const make_server = (nonce) =>
    create_handshake({
      role: 'server',
      id: 'laptop',
      display: ':2',
      token,
      random: sequence_random(nonce),
      seen_nonces: seen,
    })
  const first = await receive_handshake(make_server('server-nonce-1'), server_hello('client-nonce-1'))
  assert.ok(first.ok)
  const second = await receive_handshake(make_server('server-nonce-2'), server_hello('client-nonce-1'))
  assert.equal(second.ok, false)
  assert.ok(second.errors[0].includes('nonce replay'))

  const reflected = await receive_handshake(make_server('client-nonce-9'), server_hello('client-nonce-9'))
  assert.equal(reflected.ok, false)
  assert.ok(reflected.errors[0].includes('must differ'))
})
