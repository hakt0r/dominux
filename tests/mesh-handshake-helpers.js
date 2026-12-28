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

export const TOKEN = new TextEncoder().encode('0123456789abcdef0123456789abcdef')

export const sequence_random = (...values) => {
  let index = 0
  return () => values[index++]
}

export const server_hello = (nonce, overrides = {}) =>
  hello({ id: 'desktop-a', display: ':1', nonce, caps: ['dirty', 'clipboard', 'unknown'], ...overrides })

export const run_handshake = async (options = {}) => {
  const token = options.token ?? TOKEN
  const client = create_handshake({
    role: 'client',
    id: 'desktop-a',
    display: ':1',
    token,
    caps: options.client_caps ?? ['dirty', 'clipboard', 'unknown'],
    random: sequence_random(options.client_nonce ?? 'client-nonce-1'),
    seen_nonces: options.client_seen,
  })
  const server = create_handshake({
    role: 'server',
    id: 'laptop',
    display: ':2',
    token: options.server_token ?? TOKEN,
    caps: options.server_caps ?? ['dirty', 'deflate-raw', 'clipboard'],
    random: sequence_random(options.server_nonce ?? 'server-nonce-1'),
    seen_nonces: options.server_seen,
  })
  const start = start_handshake(client)
  const hello_out = start.send
  const challenge_out = await receive_handshake(server, hello_out)
  const auth_out = await receive_handshake(client, challenge_out.send)
  const welcome_out = await receive_handshake(server, auth_out.send)
  const finished = await receive_handshake(client, welcome_out.send)
  return { client, server, start, hello_out, challenge_out, auth_out, welcome_out, finished }
}
