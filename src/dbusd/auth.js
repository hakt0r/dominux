import { decode_utf8 } from '../dbus/validate.js'
import { DEFAULT_AUTH_TIMEOUT_MS, MAX_AUTH_LINE_BYTES, MAX_AUTH_LINES } from './limits.js'
import { concat_bytes } from './util.js'
const ENCODER = new TextEncoder()
const EMPTY = new Uint8Array(0)
const HEX = /^[0-9a-fA-F]*$/
const DECIMAL = /^[0-9]+$/
const STATE = {
  AUTH: 'auth',
  WAITING_DATA: 'waiting_data',
  WAITING_BEGIN: 'waiting_begin',
  AUTHENTICATED: 'authenticated',
  FAILED: 'failed',
}
const line_of = (text) => ENCODER.encode(`${text}\r\n`)
const rejected = (state) => line_of(`REJECTED ${state.allow_anonymous ? 'EXTERNAL ANONYMOUS' : 'EXTERNAL'}`)
const error_line = () => line_of('ERROR')
const complete_auth = (state) => {
  state.phase = STATE.WAITING_BEGIN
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
  state.phase = STATE.AUTH
  state.auth_guid = null
  return rejected(state)
}
const handle_auth = (state, tokens) => {
  if (tokens.length === 1) return rejected(state)
  if (tokens.length > 3 || tokens[1] === '') return error_line()
  const response = tokens.length === 3 ? tokens[2] : null
  if (tokens[1] === 'EXTERNAL') {
    if (response === null || response === '') {
      if (state.peer_uid === null) return rejected(state)
      state.phase = STATE.WAITING_DATA
      return line_of('DATA')
    }
    return external_matches(response, state.peer_uid) ? complete_auth(state) : rejected(state)
  }
  if (tokens[1] === 'ANONYMOUS') return state.allow_anonymous ? complete_auth(state) : rejected(state)
  return rejected(state)
}
const simple_command = (state, command, tokens, handlers) => {
  if (command === 'NEGOTIATE_UNIX_FD') return tokens.length === 1 ? handle_negotiate(state) : error_line()
  if (command === 'CANCEL') return tokens.length === 1 ? handlers.cancel(state) : error_line()
  if (command === 'ERROR') return handlers.error(state)
  return handlers.other(command, tokens)
}
const handle_waiting_data = (state, command, tokens) => {
  if (command !== 'DATA') {
    return simple_command(state, command, tokens, { cancel: rejected, error: rejected, other: () => error_line() })
  }
  if (tokens.length > 2) return error_line()
  const response = tokens.length === 2 ? tokens[1] : ''
  if (response === '') {
    return tokens.length === 2
      ? complete_auth(state)
      : (external_matches('', state.peer_uid) ? complete_auth(state) : rejected(state))
  }
  return external_matches(response, state.peer_uid) ? complete_auth(state) : rejected(state)
}
const handle_pre_auth = (state, command, tokens) => {
  if (command === 'AUTH') return handle_auth(state, tokens)
  return simple_command(state, command, tokens, { cancel: rejected, error: rejected, other: () => error_line() })
}
const handle_waiting_begin = (state, command, tokens) => {
  if (command === 'BEGIN') {
    if (tokens.length !== 1) return error_line()
    state.phase = STATE.AUTHENTICATED
    return null
  }
  if (command === 'DATA' && (tokens.length === 1 || (tokens.length === 2 && tokens[1] === ''))) return null
  return simple_command(state, command, tokens, { cancel: cancel_auth, error: cancel_auth, other: () => error_line() })
}
const make_result = (state, output, trailing = EMPTY) => ({
  output: concat_bytes(output),
  state: state.phase,
  done: state.phase === STATE.AUTHENTICATED || state.phase === STATE.FAILED,
  authenticated: state.phase === STATE.AUTHENTICATED,
  unix_fd: state.unix_fd,
  guid: state.auth_guid,
  trailing,
  error: state.phase === STATE.FAILED ? state.failure : null,
})
const normalize_options = (options) => {
  if (typeof options.guid !== 'string' || options.guid === '' || /[\r\n\0]/.test(options.guid)) {
    return new Error('dbusd: authentication requires a guid')
  }
  return {
    guid: options.guid,
    peer_uid: Number.isInteger(options.uid) && options.uid >= 0 ? options.uid : null,
    allow_anonymous: options.allow_anonymous === true,
    allow_unix_fd: options.allow_unix_fd !== false,
    timeout_ms: Number.isFinite(options.timeout_ms) && options.timeout_ms >= 0
      ? options.timeout_ms
      : DEFAULT_AUTH_TIMEOUT_MS,
    max_line_bytes: Number.isFinite(options.max_line_bytes) && options.max_line_bytes > 0
      ? Math.floor(options.max_line_bytes)
      : MAX_AUTH_LINE_BYTES,
    max_lines: Number.isFinite(options.max_lines) && options.max_lines > 0
      ? Math.floor(options.max_lines)
      : MAX_AUTH_LINES,
    clock: typeof options.now === 'function' ? options.now : () => Date.now(),
  }
}
const PHASE_HANDLERS = Object.freeze({
  [STATE.AUTH]: handle_pre_auth,
  [STATE.WAITING_DATA]: handle_waiting_data,
  [STATE.WAITING_BEGIN]: handle_waiting_begin,
})
export const create_auth = (options = {}) => {
  const config = normalize_options(options)
  if (config instanceof Error) return config
  const state = {
    ...config,
    phase: 'start',
    auth_guid: null,
    unix_fd: false,
    failure: null,
    buffer: EMPTY,
    lines: 0,
    deadline: config.clock() + config.timeout_ms,
  }
  const fail = (message, output = []) => {
    state.phase = STATE.FAILED
    state.auth_guid = null
    state.buffer = EMPTY
    state.failure = new Error(message)
    return make_result(state, output)
  }
  const feed = (bytes) => {
    if (!(bytes instanceof Uint8Array)) return fail('dbusd: authentication input must be a Uint8Array')
    if (state.phase === STATE.FAILED) return make_result(state, [])
    if (state.phase === STATE.AUTHENTICATED) return make_result(state, [], bytes)
    if (state.clock() >= state.deadline) return fail('dbusd: authentication timed out')
    let input = bytes
    if (state.phase === 'start' && input.length > 0) {
      if (input[0] !== 0) return fail('dbusd: authentication must begin with a NUL byte')
      state.phase = STATE.AUTH
      input = input.subarray(1)
    }
    state.buffer = concat_bytes([state.buffer, input])
    const output = []
    for (;;) {
      if (state.phase === STATE.AUTHENTICATED) {
        const trailing = state.buffer
        state.buffer = EMPTY
        return make_result(state, output, trailing)
      }
      const newline = state.buffer.indexOf(10)
      if (newline < 0) {
        if (state.buffer.includes(0)) return fail('dbusd: unexpected NUL byte in authentication', output)
        if (state.buffer.length > state.max_line_bytes) return fail('dbusd: authentication line too long', output)
        return make_result(state, output)
      }
      if (newline > state.max_line_bytes) return fail('dbusd: authentication line too long', output)
      state.lines += 1
      if (state.lines > state.max_lines) return fail('dbusd: too many authentication lines', output)
      const line_bytes = state.buffer.subarray(0, newline)
      state.buffer = state.buffer.subarray(newline + 1)
      const trimmed = line_bytes.length > 0 && line_bytes[line_bytes.length - 1] === 13
        ? line_bytes.subarray(0, line_bytes.length - 1)
        : line_bytes
      const line = decode_utf8(trimmed)
      if (line instanceof Error) return fail('dbusd: authentication line is not valid UTF-8', output)
      const tokens = line.split(' ')
      const response = PHASE_HANDLERS[state.phase](state, tokens[0], tokens)
      if (response !== null) output.push(response)
      if (state.phase === STATE.FAILED) return make_result(state, output)
    }
  }
  return { feed }
}
