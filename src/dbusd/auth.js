import { decode_utf8 } from '../dbus/validate.js'
import { DEFAULT_AUTH_TIMEOUT_MS, MAX_AUTH_LINES, MAX_AUTH_LINE_BYTES } from './limits.js'

const ENCODER = new TextEncoder()
const NUL = 0
const LINE_FEED = 10
const CARRIAGE_RETURN = 13
const HEX = /^[0-9a-fA-F]*$/
const DECIMAL = /^[0-9]+$/

const STATE_START = 'start'
const STATE_AUTH = 'auth'
const STATE_WAITING_DATA = 'waiting_data'
const STATE_WAITING_BEGIN = 'waiting_begin'
const STATE_AUTHENTICATED = 'authenticated'
const STATE_FAILED = 'failed'

const EMPTY = new Uint8Array(0)

const join_bytes = (parts) => {
  if (parts.length === 0) return EMPTY
  if (parts.length === 1) return parts[0]
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const concat_two = (left, right) => {
  if (left.length === 0) return right
  if (right.length === 0) return left
  return join_bytes([left, right])
}

const line_of = (text) => ENCODER.encode(`${text}\r\n`)

const mechanisms_of = (state) => (state.allow_anonymous ? 'EXTERNAL ANONYMOUS' : 'EXTERNAL')

const rejected_line = (state) => line_of(`REJECTED ${mechanisms_of(state)}`)

const error_line = () => line_of('ERROR')

const complete_auth = (state) => {
  state.phase = STATE_WAITING_BEGIN
  state.auth_guid = state.guid
  return line_of(`OK ${state.guid}`)
}

const decode_hex = (text) => {
  if (text.length % 2 !== 0 || !HEX.test(text)) return new Error('dbusd: invalid hex authentication response')
  const out = new Uint8Array(text.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(text.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

const external_matches = (response, peer_uid) => {
  if (response === null || response === '') return peer_uid !== null
  if (peer_uid === null) return false
  const bytes = decode_hex(response)
  if (bytes instanceof Error) return false
  const text = decode_utf8(bytes)
  if (text instanceof Error || !DECIMAL.test(text)) return false
  const claimed = Number(text)
  return Number.isSafeInteger(claimed) && claimed === peer_uid
}

const handle_negotiate = (state) => {
  if (!state.allow_unix_fd) return error_line()
  state.unix_fd = true
  return line_of('AGREE_UNIX_FD')
}

const cancel_auth = (state) => {
  state.phase = STATE_AUTH
  state.auth_guid = null
  return rejected_line(state)
}

const challenge_external = (state) => {
  if (state.peer_uid === null) return rejected_line(state)
  state.phase = STATE_WAITING_DATA
  return line_of('DATA')
}

const handle_auth = (state, tokens) => {
  if (tokens.length === 1) return rejected_line(state)
  if (tokens.length > 3) return error_line()
  const mechanism = tokens[1]
  if (mechanism === '') return error_line()
  const response = tokens.length === 3 ? tokens[2] : null
  if (mechanism === 'EXTERNAL') {
    if (response === null || response === '') return challenge_external(state)
    return external_matches(response, state.peer_uid) ? complete_auth(state) : rejected_line(state)
  }
  if (mechanism === 'ANONYMOUS') {
    return state.allow_anonymous ? complete_auth(state) : rejected_line(state)
  }
  return rejected_line(state)
}

const handle_waiting_data = (state, command, tokens) => {
  if (command === 'DATA') {
    if (tokens.length > 2) return error_line()
    if (tokens.length === 2 && tokens[1] === '') return complete_auth(state)
    const response = tokens.length === 2 ? tokens[1] : ''
    return external_matches(response, state.peer_uid) ? complete_auth(state) : rejected_line(state)
  }
  if (command === 'CANCEL') return tokens.length === 1 ? rejected_line(state) : error_line()
  if (command === 'ERROR') return rejected_line(state)
  return error_line()
}

const handle_pre_auth = (state, command, tokens) => {
  if (command === 'AUTH') return handle_auth(state, tokens)
  if (command === 'NEGOTIATE_UNIX_FD') {
    return tokens.length === 1 ? handle_negotiate(state) : error_line()
  }
  if (command === 'CANCEL') return tokens.length === 1 ? rejected_line(state) : error_line()
  if (command === 'ERROR') return rejected_line(state)
  if (command === 'BEGIN') return error_line()
  return error_line()
}

const handle_waiting_begin = (state, command, tokens) => {
  if (command === 'BEGIN') {
    if (tokens.length !== 1) return error_line()
    state.phase = STATE_AUTHENTICATED
    return null
  }
  if (command === 'NEGOTIATE_UNIX_FD') {
    return tokens.length === 1 ? handle_negotiate(state) : error_line()
  }
  if (command === 'CANCEL') return tokens.length === 1 ? cancel_auth(state) : error_line()
  if (command === 'ERROR') return cancel_auth(state)
  if (command === 'DATA' && (tokens.length === 1 || (tokens.length === 2 && tokens[1] === ''))) return null
  return error_line()
}

const handle_line = (state, line) => {
  const tokens = line.split(' ')
  const command = tokens[0]
  if (state.phase === STATE_AUTH) return handle_pre_auth(state, command, tokens)
  if (state.phase === STATE_WAITING_DATA) return handle_waiting_data(state, command, tokens)
  return handle_waiting_begin(state, command, tokens)
}

const make_result = (state, output, trailing = EMPTY) => ({
  output: join_bytes(output),
  state: state.phase,
  done: state.phase === STATE_AUTHENTICATED || state.phase === STATE_FAILED,
  authenticated: state.phase === STATE_AUTHENTICATED,
  unix_fd: state.unix_fd,
  guid: state.auth_guid,
  trailing,
  error: state.phase === STATE_FAILED ? state.failure : null,
})

const normalize_options = (options) => {
  if (typeof options.guid !== 'string' || options.guid === '' || /[\r\n\0]/.test(options.guid)) {
    return new Error('dbusd: authentication requires a guid')
  }
  const timeout_ms = Number.isFinite(options.timeout_ms) && options.timeout_ms >= 0
    ? options.timeout_ms
    : DEFAULT_AUTH_TIMEOUT_MS
  const max_line_bytes = Number.isFinite(options.max_line_bytes) && options.max_line_bytes > 0
    ? Math.floor(options.max_line_bytes)
    : MAX_AUTH_LINE_BYTES
  const max_lines = Number.isFinite(options.max_lines) && options.max_lines > 0
    ? Math.floor(options.max_lines)
    : MAX_AUTH_LINES
  return {
    guid: options.guid,
    peer_uid: Number.isInteger(options.uid) && options.uid >= 0 ? options.uid : null,
    allow_anonymous: options.allow_anonymous === true,
    allow_unix_fd: options.allow_unix_fd !== false,
    timeout_ms,
    max_line_bytes,
    max_lines,
    clock: typeof options.now === 'function' ? options.now : () => Date.now(),
  }
}

export const create_auth = (options = {}) => {
  const config = normalize_options(options)
  if (config instanceof Error) return config
  const started = config.clock()
  const state = {
    ...config,
    phase: STATE_START,
    auth_guid: null,
    unix_fd: false,
    failure: null,
    buffer: EMPTY,
    lines: 0,
    deadline: started + config.timeout_ms,
  }
  const fail = (message, output = []) => {
    state.phase = STATE_FAILED
    state.auth_guid = null
    state.buffer = EMPTY
    state.failure = new Error(message)
    return make_result(state, output)
  }
  const feed = (bytes) => {
    if (!(bytes instanceof Uint8Array)) return fail('dbusd: authentication input must be a Uint8Array')
    if (state.phase === STATE_FAILED) return make_result(state, [])
    if (state.phase === STATE_AUTHENTICATED) return make_result(state, [], bytes)
    if (state.clock() >= state.deadline) return fail('dbusd: authentication timed out')
    let input = bytes
    if (state.phase === STATE_START && input.length > 0) {
      if (input[0] !== NUL) return fail('dbusd: authentication must begin with a NUL byte')
      state.phase = STATE_AUTH
      input = input.subarray(1)
    }
    state.buffer = concat_two(state.buffer, input)
    const output = []
    for (;;) {
      if (state.phase === STATE_AUTHENTICATED) {
        const trailing = state.buffer
        state.buffer = EMPTY
        return make_result(state, output, trailing)
      }
      const newline = state.buffer.indexOf(LINE_FEED)
      if (newline < 0) {
        if (state.buffer.includes(NUL)) return fail('dbusd: unexpected NUL byte in authentication', output)
        if (state.buffer.length > state.max_line_bytes) return fail('dbusd: authentication line too long', output)
        return make_result(state, output)
      }
      if (newline > state.max_line_bytes) return fail('dbusd: authentication line too long', output)
      state.lines += 1
      if (state.lines > state.max_lines) return fail('dbusd: too many authentication lines', output)
      const line_bytes = state.buffer.subarray(0, newline)
      state.buffer = state.buffer.subarray(newline + 1)
      const trimmed = line_bytes.length > 0 && line_bytes[line_bytes.length - 1] === CARRIAGE_RETURN
        ? line_bytes.subarray(0, line_bytes.length - 1)
        : line_bytes
      const line = decode_utf8(trimmed)
      if (line instanceof Error) return fail('dbusd: authentication line is not valid UTF-8', output)
      const response = handle_line(state, line)
      if (response !== null) output.push(response)
      if (state.phase === STATE_FAILED) return make_result(state, output)
    }
  }
  return { feed }
}
