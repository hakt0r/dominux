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
await test('client nonces are checked for replay', async () => {
  const seen = new Set()
  const make_client = (nonce) =>
    create_handshake({
      role: 'client',
      id: 'desktop-a',
      display: ':1',
      token: TOKEN,
      random: sequence_random(nonce),
      seen_nonces: seen,
    })
  const first = make_client('client-nonce-a')
  const started_first = start_handshake(first)
  const fields_first = {
    proto: 1,
    clientId: 'desktop-a',
    display: ':1',
    clientNonce: 'client-nonce-a',
    serverNonce: 'server-nonce-1',
  }
  const accepted = await receive_handshake(
    first,
    challenge({
      nonce: 'server-nonce-1',
      proof: await challenge_proof(TOKEN, fields_first),
    }),
  )
  assert.ok(accepted.ok)
  assert.ok(started_first.ok)

  const second = make_client('client-nonce-b')
  start_handshake(second)
  const fields_second = { ...fields_first, clientNonce: 'client-nonce-b' }
  const replayed = await receive_handshake(
    second,
    challenge({
      nonce: 'server-nonce-1',
      proof: await challenge_proof(TOKEN, fields_second),
    }),
  )
  assert.equal(replayed.ok, false)
  assert.ok(replayed.errors[0].includes('nonce replay'))
})
await test('unexpected messages and phases fail cleanly', async () => {
  const client = create_handshake({
    role: 'client',
    id: 'desktop-a',
    display: ':1',
    token: TOKEN,
    random: sequence_random('client-nonce-1'),
  })
  start_handshake(client)
  const wrong_client = await receive_handshake(client, welcome({ id: 'laptop', display: ':2', caps: [] }))
  assert.equal(wrong_client.ok, false)
  assert.ok(wrong_client.errors[0].includes('unexpected WELCOME'))
  const server = create_handshake({
    role: 'server',
    id: 'laptop',
    display: ':2',
    token: TOKEN,
    random: sequence_random('server-nonce-1'),
  })
  const wrong_server = await receive_handshake(server, auth({ nonce: 'n', proof: 'p' }))
  assert.equal(wrong_server.ok, false)
  assert.ok(wrong_server.errors[0].includes('unexpected AUTH'))
  const started = create_handshake({
    role: 'client',
    id: 'a',
    display: ':1',
    token: TOKEN,
    random: sequence_random('n1'),
  })
  start_handshake(started)
  assert.equal(start_handshake(started).ok, false)
})
await test('peer ERROR messages and bad input are failures', async () => {
  const client = create_handshake({
    role: 'client',
    id: 'desktop-a',
    display: ':1',
    token: TOKEN,
    random: sequence_random('client-nonce-1'),
  })
  start_handshake(client)
  const remote = await receive_handshake(client, error_message({ code: 'auth', message: 'go away' }))
  assert.equal(remote.ok, false)
  assert.ok(remote.errors[0].includes('peer error auth: go away'))
  assert.equal(remote.remote.code, 'auth')
  const bad_message = await receive_handshake(
    create_handshake({ role: 'server', id: 's', display: ':1', token: TOKEN }),
    { type: 999, metadata: {} },
  )
  assert.equal(bad_message.ok, false)
})
await test('missing token, failed random sources and unavailable crypto are values', async () => {
  const no_token = create_handshake({
    role: 'client',
    id: 'a',
    display: ':1',
    token: '',
    random: sequence_random('nonce-1'),
  })
  const started = start_handshake(no_token)
  assert.equal(started.ok, false)
  assert.ok(started.errors[0].includes('token'))
  const bad_random = create_handshake({ role: 'client', id: 'a', display: ':1', token: TOKEN, random: () => null })
  const random_fail = start_handshake(bad_random)
  assert.equal(random_fail.ok, false)
  assert.ok(random_fail.errors[0].includes('random source failed'))
  const throwing = create_handshake({
    role: 'client',
    id: 'a',
    display: ':1',
    token: TOKEN,
    random: () => {
      throw new Error('nope')
    },
  })
  assert.equal(start_handshake(throwing).ok, false)
  const bad_subtle = create_handshake({
    role: 'server',
    id: 'laptop',
    display: ':2',
    token: TOKEN,
    random: sequence_random('server-nonce-1'),
    subtle: {},
  })
  const crypto_fail = await receive_handshake(bad_subtle, server_hello('client-nonce-1'))
  assert.equal(crypto_fail.ok, false)
  assert.ok(crypto_fail.errors[0].includes('crypto.subtle'))
})
await test('handshake rejects unoffered negotiated capabilities and empty messages', async () => {
  const result = await run_handshake({ client_caps: ['dirty'] })
  assert.ok(result.finished.ok)
  assert.deepEqual(result.finished.caps, ['dirty'])
  const client = create_handshake({
    role: 'client',
    id: 'desktop-a',
    display: ':1',
    token: TOKEN,
    caps: ['dirty'],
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
  const passed = await receive_handshake(
    client,
    challenge({
      nonce: 'server-nonce-1',
      proof: await challenge_proof(TOKEN, fields),
    }),
  )
  assert.ok(passed.ok)
  const rejected = await receive_handshake(
    client,
    welcome({ id: 'laptop', display: ':2', caps: ['dirty', 'clipboard'] }),
  )
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('unoffered capability'))
})
