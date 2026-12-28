// auth — PulseAudio version/cookie handshake, state machine and cookie policy.

import {
  COOKIE_LENGTH,
  COOKIE_MODE,
  COMMAND_AUTH,
  COMMAND_ERROR,
  COMMAND_REGISTER_MEMFD_SHMID,
  COMMAND_REPLY,
  COMMAND_SET_CLIENT_NAME,
  ERROR_VERSION,
  MIN_PROTOCOL_VERSION,
  PROTOCOL_FLAG_MEMFD,
  PROTOCOL_FLAG_SHM,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_MASK,
} from './constants.js'
import { parse_register_memfd_payload } from './shm.js'
import { create_reader, create_writer } from './tagstruct.js'

const ok = (value, next) => ({ ok: true, value, next })
const partial = () => ({ ok: false, partial: true })
const clean = (message) => String(message).replace(/^(pulse|audio):\s*/, '')
const failure = (message) => ({
  ok: false,
  partial: false,
  error: new Error(`audio: ${clean(message)}`),
})
const lift = (result) => (result.ok ? result : result.partial ? partial() : failure(result.error.message))
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const is_u32 = (value) => Number.isInteger(value) && value >= 0 && value <= 0xffffffff
const closed_state = (state) => ({ ...state, phase: 'closed' })
const close_result = (state, error, reply = null) => ({
  ok: false,
  state: closed_state(state),
  close: true,
  error: error instanceof Error ? error : new Error(String(error)),
  reply,
})

export const constant_time_equal = (left, right) => {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array)) return false
  const length = Math.max(left.length, right.length)
  let difference = left.length ^ right.length
  for (let index = 0; index < length; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0)
  }
  return difference === 0
}

export const pack_version = (version, options = {}) => {
  if (!Number.isInteger(version) || version < 0 || version > PROTOCOL_VERSION_MASK) {
    return new Error('audio: invalid protocol version')
  }
  const shm = options?.shm === true ? PROTOCOL_FLAG_SHM : 0
  const memfd = options?.memfd === true ? PROTOCOL_FLAG_MEMFD : 0
  return (version | shm | memfd) >>> 0
}

export const unpack_version = (raw) => {
  if (!is_u32(raw)) return new Error('audio: invalid wire protocol version')
  const version = raw & PROTOCOL_VERSION_MASK
  return {
    version,
    shm: version >= 13 && ((raw & PROTOCOL_FLAG_SHM) >>> 0) !== 0,
    memfd: version >= 31 && ((raw & PROTOCOL_FLAG_MEMFD) >>> 0) !== 0,
  }
}

export const cookie_path = (env = {}) => {
  const source = is_object(env) ? env : {}
  const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')
  const strip = (path) => path.replace(/\/+$/, '')
  const explicit = nonempty(source.PULSE_COOKIE)
  if (explicit !== '') return explicit
  const config_home = nonempty(source.XDG_CONFIG_HOME)
  if (config_home !== '') return `${strip(config_home)}/pulse/cookie`
  const home = nonempty(source.HOME)
  if (home !== '') return `${strip(home)}/.config/pulse/cookie`
  return new Error('audio: cannot resolve pulse cookie path')
}

export const cookie_plan = (options = {}) => {
  const source = is_object(options) ? options : {}
  const path = cookie_path(source.env ?? {})
  if (path instanceof Error) return path
  if (source.exists === true) {
    if (source.length !== COOKIE_LENGTH) {
      return new Error(`audio: existing cookie ${path} is not ${COOKIE_LENGTH} bytes`)
    }
    return { path, create: false, length: COOKIE_LENGTH, mode: COOKIE_MODE }
  }
  return { path, create: true, length: COOKIE_LENGTH, mode: COOKIE_MODE }
}

const call_random = (random, count) => {
  if (typeof random !== 'function') return new Error('audio: random source must be a function')
  try {
    return random(count)
  } catch (error) {
    return error instanceof Error ? error : new Error('audio: random source failed')
  }
}

export const new_cookie = (random) => {
  const bytes = call_random(random, COOKIE_LENGTH)
  if (bytes instanceof Error) return bytes
  if (!(bytes instanceof Uint8Array) || bytes.length !== COOKIE_LENGTH) {
    return new Error(`audio: random source must return ${COOKIE_LENGTH} bytes`)
  }
  return bytes.slice()
}

export const random_server_cookie = (random) => {
  const bytes = call_random(random, 4)
  if (bytes instanceof Error) return bytes
  if (!(bytes instanceof Uint8Array) || bytes.length !== 4) {
    return new Error('audio: random source must return 4 bytes')
  }
  return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, false)
}

export const encode_auth_request = (options = {}) => {
  if (!is_object(options)) return new Error('audio: auth request options must be an object')
  const { tag, cookie, version = PROTOCOL_VERSION, shm = false, memfd = false } = options
  if (!is_u32(tag)) return new Error('audio: invalid tag')
  if (!(cookie instanceof Uint8Array) || cookie.length !== COOKIE_LENGTH) {
    return new Error(`audio: auth cookie must be ${COOKIE_LENGTH} bytes`)
  }
  const packed = pack_version(version, { shm, memfd })
  if (packed instanceof Error) return packed
  const writer = create_writer()
  writer.u32(COMMAND_AUTH)
  writer.u32(tag)
  writer.u32(packed)
  writer.arbitrary(cookie)
  return writer.bytes()
}

export const encode_auth_reply = (options = {}) => {
  if (!is_object(options)) return new Error('audio: auth reply options must be an object')
  const { tag, version = PROTOCOL_VERSION, shm = false, memfd = false } = options
  if (!is_u32(tag)) return new Error('audio: invalid tag')
  const packed = pack_version(version, { shm, memfd })
  if (packed instanceof Error) return packed
  const writer = create_writer()
  writer.u32(COMMAND_REPLY)
  writer.u32(tag)
  writer.u32(packed)
  return writer.bytes()
}

export const encode_error_reply = (tag, error) => {
  if (!is_u32(tag) || !is_u32(error)) return new Error('audio: invalid error reply')
  const writer = create_writer()
  writer.u32(COMMAND_ERROR)
  writer.u32(tag)
  writer.u32(error)
  return writer.bytes()
}

export const encode_client_name = (options = {}) => {
  if (!is_object(options)) return new Error('audio: client name options must be an object')
  const { tag, version = PROTOCOL_VERSION, proplist = new Map(), name = null } = options
  if (!is_u32(tag)) return new Error('audio: invalid tag')
  const writer = create_writer()
  writer.u32(COMMAND_SET_CLIENT_NAME)
  writer.u32(tag)
  if (version >= 13) writer.proplist(proplist)
  else writer.string(name)
  return writer.bytes()
}

const encode_client_name_reply = (tag, version, client_index) => {
  if (!is_u32(tag) || !is_u32(client_index)) return new Error('audio: invalid client name reply')
  const writer = create_writer()
  writer.u32(COMMAND_REPLY)
  writer.u32(tag)
  if (version >= 13) writer.u32(client_index)
  return writer.bytes()
}

export const parse_auth_request = (bytes) => {
  const reader = create_reader(bytes)
  const command = lift(reader.read_u32())
  if (!command.ok) return command
  const tag = lift(reader.read_u32())
  if (!tag.ok) return tag
  if (command.value !== COMMAND_AUTH) return failure('expected AUTH command')
  const raw = lift(reader.read_u32())
  if (!raw.ok) return raw
  const cookie = lift(reader.read_arbitrary(COOKIE_LENGTH))
  if (!cookie.ok) return cookie
  if (!reader.eof()) return failure('AUTH carries trailing bytes')
  const unpacked = unpack_version(raw.value)
  if (unpacked instanceof Error) return failure(unpacked.message)
  return ok({
    tag: tag.value,
    raw_version: raw.value,
    version: unpacked.version,
    shm: unpacked.shm,
    memfd: unpacked.memfd,
    cookie: cookie.value,
  }, reader.position)
}

const parse_client_name = (bytes, version) => {
  const reader = create_reader(bytes)
  const command = lift(reader.read_u32())
  if (!command.ok) return command
  const tag = lift(reader.read_u32())
  if (!tag.ok) return tag
  if (command.value !== COMMAND_SET_CLIENT_NAME) return failure('expected SET_CLIENT_NAME command')
  let proplist = null
  let application_name = null
  if (version >= 13) {
    const props = lift(reader.read_proplist())
    if (!props.ok) return props
    proplist = props.value
  } else {
    const name = lift(reader.read_string())
    if (!name.ok) return name
    application_name = name.value
  }
  if (!reader.eof()) return failure('SET_CLIENT_NAME carries trailing bytes')
  return ok({ tag: tag.value, proplist, application_name }, reader.position)
}

export const authorize_peer = (options = {}) => {
  if (!is_object(options)) return false
  if (options.anonymous === true) return true
  if (!Number.isInteger(options.peer_uid) || !Number.isInteger(options.server_uid)) return false
  if (options.peer_uid !== options.server_uid) return false
  return constant_time_equal(options.client_cookie, options.server_cookie)
}

export const create_server_handshake = (options = {}) => {
  if (!is_object(options)) return new Error('audio: handshake options must be an object')
  if (!(options.cookie instanceof Uint8Array) || options.cookie.length !== COOKIE_LENGTH) {
    return new Error(`audio: server cookie must be ${COOKIE_LENGTH} bytes`)
  }
  const server_version = options.server_version ?? PROTOCOL_VERSION
  if (!Number.isInteger(server_version) || server_version < MIN_PROTOCOL_VERSION || server_version > PROTOCOL_VERSION_MASK) {
    return new Error('audio: invalid server version')
  }
  const valid_uid = (value) => value === null || (Number.isInteger(value) && value >= 0)
  const server_uid = options.server_uid ?? null
  const peer_uid = options.peer_uid ?? null
  if (!valid_uid(server_uid) || !valid_uid(peer_uid)) return new Error('audio: invalid uid')
  const client_index = options.client_index ?? 0
  if (!is_u32(client_index)) return new Error('audio: invalid client index')
  const server_cookie = options.server_cookie ?? 0
  if (!is_u32(server_cookie)) return new Error('audio: invalid server cookie')
  return {
    phase: 'auth',
    server_version,
    server_uid,
    peer_uid,
    cookie: options.cookie.slice(),
    anonymous: options.anonymous === true,
    shm_supported: options.shm === true,
    memfd_supported: options.memfd === true,
    client_index,
    server_cookie,
    version: 0,
    raw_version: 0,
    shm: false,
    memfd: false,
    authorized: false,
    proplist: null,
    application_name: null,
  }
}

const failed_step = (state, parsed) => {
  if (parsed.partial) return { ok: false, partial: true, state }
  return close_result(state, parsed.error)
}

const step_auth = (state, bytes) => {
  const parsed = parse_auth_request(bytes)
  if (!parsed.ok) return failed_step(state, parsed)
  const request = parsed.value
  if (request.version < MIN_PROTOCOL_VERSION) {
    const reply = encode_error_reply(request.tag, ERROR_VERSION)
    return {
      ok: false,
      state: closed_state(state),
      close: true,
      error: new Error('audio: unsupported protocol version'),
      error_code: ERROR_VERSION,
      reply,
    }
  }
  const allowed = authorize_peer({
    anonymous: state.anonymous,
    peer_uid: state.peer_uid,
    server_uid: state.server_uid,
    client_cookie: request.cookie,
    server_cookie: state.cookie,
  })
  if (!allowed) {
    return {
      ok: false,
      state: closed_state(state),
      close: true,
      error: new Error('audio: authentication failed'),
      denied: true,
      reply: null,
    }
  }
  const same_uid = Number.isInteger(state.peer_uid) && state.peer_uid === state.server_uid
  const shm_allowed = state.shm_supported && same_uid && request.version >= 10 &&
    (request.version < 13 || request.shm)
  const memfd = state.memfd_supported && shm_allowed && request.version >= 32 && request.memfd
  const shm = memfd
  const reply = encode_auth_reply({ tag: request.tag, version: state.server_version, shm, memfd })
  if (reply instanceof Error) return close_result(state, reply)
  const next = {
    ...state,
    phase: 'name',
    version: request.version,
    raw_version: request.raw_version,
    shm,
    memfd,
    authorized: true,
  }
  return { ok: true, state: next, reply }
}

const first_command = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 5) return null
  const reader = create_reader(bytes)
  const command = reader.read_u32()
  return command.ok ? command.value : null
}

const step_name = (state, bytes) => {
  if (first_command(bytes) === COMMAND_REGISTER_MEMFD_SHMID) {
    const registration = parse_register_memfd_payload(bytes)
    if (registration instanceof Error) return failed_step(state, failure(registration.message))
    return { ok: true, state, reply: null, shm_register: registration }
  }
  const parsed = parse_client_name(bytes, state.version)
  if (!parsed.ok) return failed_step(state, parsed)
  const reply = encode_client_name_reply(parsed.value.tag, state.version, state.client_index)
  if (reply instanceof Error) return close_result(state, reply)
  const next = {
    ...state,
    phase: 'ready',
    proplist: parsed.value.proplist,
    application_name: parsed.value.application_name,
  }
  return { ok: true, state: next, reply }
}

export const step_handshake = (state, bytes) => {
  if (!is_object(state) || typeof state.phase !== 'string') {
    return { ok: false, partial: false, error: new Error('audio: invalid handshake state'), reply: null }
  }
  if (state.phase === 'auth') return step_auth(state, bytes)
  if (state.phase === 'name') return step_name(state, bytes)
  return {
    ok: false,
    state,
    close: state.phase === 'closed',
    error: new Error('audio: handshake is not accepting messages'),
    reply: null,
  }
}
