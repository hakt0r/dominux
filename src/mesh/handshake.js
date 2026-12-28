import {
  CAPABILITIES,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  auth,
  challenge,
  hello,
  message_type_name,
  parse_message,
  welcome,
} from './protocol.js'
import { hmac_sha256_hex, hmac_verify, to_hex } from './hmac.js'

export const NONCE_BYTES = 16
export const CHALLENGE_LABEL = 'challenge'
export const AUTH_LABEL = 'auth'

const default_random = (length) => {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

const unique = (items) => [...new Set(items)]

const normalize_caps = (value, fallback = CAPABILITIES) => {
  if (value === undefined || value === null) return [...fallback]
  if (!Array.isArray(value)) return []
  return unique(value.filter((item) => typeof item === 'string' && item.trim() !== '').map((item) => item.trim()))
}

const has_token = (token) => {
  if (token instanceof Uint8Array) return token.length > 0
  return typeof token === 'string' && token !== ''
}

const next_nonce = (handshake) => {
  const source = typeof handshake.random === 'function' ? handshake.random : default_random
  let value = null
  try {
    value = source(NONCE_BYTES)
  } catch {
    return null
  }
  if (typeof value === 'string' && value.length >= 4) return value
  if (value instanceof Uint8Array && value.length > 0) return to_hex(value)
  if (Array.isArray(value) && value.length > 0) return to_hex(Uint8Array.from(value))
  return null
}

const remember_nonce = (handshake, nonce) => {
  if (typeof nonce !== 'string' || nonce === '') return false
  if (handshake.seen_nonces.has(nonce)) return false
  handshake.seen_nonces.add(nonce)
  return true
}

export const transcript = ({ proto = PROTOCOL_VERSION, clientId, display, clientNonce, serverNonce }) =>
  JSON.stringify(['dominux-mesh', proto, clientId, display, clientNonce, serverNonce])

const proof_message = (label, fields) => `${label}:${transcript(fields)}`

export const proof_for = (token, label, fields, subtle = globalThis.crypto?.subtle) =>
  hmac_sha256_hex(token, proof_message(label, fields), subtle)

export const challenge_proof = (token, fields, subtle) => proof_for(token, CHALLENGE_LABEL, fields, subtle)
export const auth_proof = (token, fields, subtle) => proof_for(token, AUTH_LABEL, fields, subtle)

const verify_proof = (token, label, fields, proof, subtle) =>
  hmac_verify(token, proof_message(label, fields), proof, subtle)

const failure = (handshake, errors, extra = {}) => {
  handshake.phase = 'failed'
  handshake.done = false
  handshake.errors = errors
  return { ok: false, errors, ...extra }
}

const success = (handshake, fields) => ({
  ok: true,
  state: handshake.phase,
  done: handshake.done,
  ...fields,
})

const fields_of = (handshake) => ({
  proto: PROTOCOL_VERSION,
  clientId: handshake.clientId,
  display: handshake.clientDisplay,
  clientNonce: handshake.clientNonce,
  serverNonce: handshake.serverNonce,
})

const session_of = (handshake) => {
  const client_side = handshake.role === 'client'
  return {
    role: handshake.role,
    local: { id: handshake.id, display: handshake.display },
    peer: {
      id: client_side ? handshake.peerId : handshake.clientId,
      display: client_side ? handshake.peerDisplay : handshake.clientDisplay,
    },
    caps: [...(handshake.negotiatedCaps ?? [])],
    clientNonce: handshake.clientNonce,
    serverNonce: handshake.serverNonce,
  }
}

export const create_handshake = (options = {}) => ({
  role: options.role,
  id: options.id,
  display: options.display,
  token: options.token,
  caps: normalize_caps(options.caps),
  random: options.random ?? default_random,
  subtle: options.subtle ?? globalThis.crypto?.subtle,
  seen_nonces: options.seen_nonces instanceof Set ? options.seen_nonces : new Set(options.seen_nonces ?? []),
  phase: options.role === 'client' ? 'init' : 'await_hello',
  done: false,
  errors: [],
  clientId: options.role === 'client' ? options.id : null,
  clientDisplay: options.role === 'client' ? options.display : null,
  clientCaps: null,
  clientNonce: null,
  serverNonce: null,
  peerId: null,
  peerDisplay: null,
  negotiatedCaps: null,
})

export const start_handshake = (handshake) => {
  if (handshake.role !== 'client' && handshake.role !== 'server') {
    return failure(handshake, [`unknown handshake role ${JSON.stringify(handshake.role)}`])
  }
  if (handshake.role !== 'client') return { ok: true, send: null, done: false, state: handshake.phase }
  if (handshake.phase !== 'init') return { ok: false, errors: ['handshake already started'] }
  if (!has_token(handshake.token)) return failure(handshake, ['shared token is required'])
  if (!Array.isArray(handshake.caps)) return failure(handshake, ['caps must be an array'])
  const nonce = next_nonce(handshake)
  if (nonce === null) return failure(handshake, ['random source failed'])
  if (!remember_nonce(handshake, nonce)) return failure(handshake, ['random source produced a replayed nonce'])
  handshake.clientNonce = nonce
  handshake.phase = 'await_challenge'
  const message = hello({ proto: PROTOCOL_VERSION, id: handshake.id, display: handshake.display, nonce, caps: handshake.caps })
  return success(handshake, { send: message })
}

const receive_client = async (handshake, message) => {
  if (handshake.phase === 'await_challenge') {
    if (message.type !== MESSAGE_TYPES.CHALLENGE) {
      return failure(handshake, [`unexpected ${message_type_name(message.type)} while awaiting CHALLENGE`])
    }
    const { nonce, proof } = message.metadata
    if (nonce === handshake.clientNonce) return failure(handshake, ['server nonce must differ from the client nonce'])
    if (handshake.seen_nonces.has(nonce)) return failure(handshake, ['nonce replay rejected'])
    handshake.serverNonce = nonce
    const fields = fields_of(handshake)
    const verified = await verify_proof(handshake.token, CHALLENGE_LABEL, fields, proof, handshake.subtle)
    if (verified instanceof Error) return failure(handshake, [verified.message])
    if (!verified) return failure(handshake, ['challenge proof rejected'])
    if (!remember_nonce(handshake, nonce)) return failure(handshake, ['nonce replay rejected'])
    const proof_out = await proof_for(handshake.token, AUTH_LABEL, fields, handshake.subtle)
    if (proof_out instanceof Error) return failure(handshake, [proof_out.message])
    handshake.phase = 'await_welcome'
    return success(handshake, { send: auth({ nonce, proof: proof_out }) })
  }
  if (handshake.phase === 'await_welcome') {
    if (message.type !== MESSAGE_TYPES.WELCOME) {
      return failure(handshake, [`unexpected ${message_type_name(message.type)} while awaiting WELCOME`])
    }
    const meta = message.metadata
    if (meta.proto !== PROTOCOL_VERSION) return failure(handshake, [`unsupported protocol version ${meta.proto}`])
    const offered = new Set(handshake.caps)
    const unoffered = meta.caps.filter((cap) => !offered.has(cap))
    if (unoffered.length > 0) return failure(handshake, [`server selected unoffered capability ${unoffered.join(', ')}`])
    handshake.negotiatedCaps = [...meta.caps]
    handshake.peerId = meta.id
    handshake.peerDisplay = meta.display
    handshake.done = true
    handshake.phase = 'done'
    return success(handshake, { send: null, caps: handshake.negotiatedCaps, session: session_of(handshake) })
  }
  return failure(handshake, [`unexpected ${message_type_name(message.type)} in phase ${handshake.phase}`])
}

const receive_server = async (handshake, message) => {
  if (handshake.phase === 'await_hello') {
    if (message.type !== MESSAGE_TYPES.HELLO) {
      return failure(handshake, [`unexpected ${message_type_name(message.type)} while awaiting HELLO`])
    }
    const meta = message.metadata
    if (meta.proto !== PROTOCOL_VERSION) return failure(handshake, [`unsupported protocol version ${meta.proto}`])
    if (handshake.seen_nonces.has(meta.nonce)) return failure(handshake, ['nonce replay rejected'])
    handshake.clientId = meta.id
    handshake.clientDisplay = meta.display
    handshake.clientCaps = [...meta.caps]
    handshake.clientNonce = meta.nonce
    handshake.seen_nonces.add(meta.nonce)
    const server_nonce = next_nonce(handshake)
    if (server_nonce === null) return failure(handshake, ['random source failed'])
    if (server_nonce === meta.nonce) return failure(handshake, ['server nonce must differ from the client nonce'])
    if (!remember_nonce(handshake, server_nonce)) return failure(handshake, ['random source produced a replayed nonce'])
    handshake.serverNonce = server_nonce
    const proof = await proof_for(handshake.token, CHALLENGE_LABEL, fields_of(handshake), handshake.subtle)
    if (proof instanceof Error) return failure(handshake, [proof.message])
    handshake.phase = 'await_auth'
    return success(handshake, { send: challenge({ nonce: server_nonce, proof }) })
  }
  if (handshake.phase === 'await_auth') {
    if (message.type !== MESSAGE_TYPES.AUTH) {
      return failure(handshake, [`unexpected ${message_type_name(message.type)} while awaiting AUTH`])
    }
    const meta = message.metadata
    if (meta.nonce !== handshake.serverNonce) return failure(handshake, ['auth nonce mismatch'])
    const verified = await verify_proof(handshake.token, AUTH_LABEL, fields_of(handshake), meta.proof, handshake.subtle)
    if (verified instanceof Error) return failure(handshake, [verified.message])
    if (!verified) return failure(handshake, ['auth proof rejected'])
    const supported = new Set(handshake.caps)
    const negotiated = (handshake.clientCaps ?? []).filter((cap) => supported.has(cap))
    handshake.negotiatedCaps = negotiated
    handshake.done = true
    handshake.phase = 'done'
    const message_out = welcome({ proto: PROTOCOL_VERSION, id: handshake.id, display: handshake.display, caps: negotiated })
    return success(handshake, { send: message_out, caps: negotiated, session: session_of(handshake) })
  }
  return failure(handshake, [`unexpected ${message_type_name(message.type)} in phase ${handshake.phase}`])
}

export const receive_handshake = async (handshake, raw) => {
  const parsed = parse_message(raw)
  if (!parsed.ok) return failure(handshake, parsed.errors)
  const message = parsed.message
  if (message.type === MESSAGE_TYPES.ERROR) {
    return failure(handshake, [`peer error ${message.metadata.code}: ${message.metadata.message}`], { remote: message.metadata })
  }
  if (handshake.role !== 'client' && handshake.role !== 'server') {
    return failure(handshake, [`unknown handshake role ${JSON.stringify(handshake.role)}`])
  }
  if (!has_token(handshake.token)) return failure(handshake, ['shared token is required'])
  if (handshake.phase === 'failed') return { ok: false, errors: handshake.errors.length > 0 ? handshake.errors : ['handshake failed'] }
  if (handshake.done) return { ok: false, errors: ['handshake is already complete'] }
  return handshake.role === 'client'
    ? receive_client(handshake, message)
    : receive_server(handshake, message)
}
