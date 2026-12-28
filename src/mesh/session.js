// session — one peer connection: HELLO/CHALLENGE/AUTH/WELCOME handshake,
// capability negotiation, window list exchange, subscribe/frame/ack routing,
// input and clipboard gating, PING/PONG and reset.
//
// Side effects reach X only through injected source/proxy/input/clipboard
// adapters; this wave's defaults are in-memory no-ops.

import {
  CAP_CLIPBOARD,
  CAPABILITIES,
  MESSAGE_TYPES,
  error_message,
  message_type_name,
  parse_message,
  validate_window_meta,
  window_list as window_list_message,
} from './protocol.js'
import { create_handshake, receive_handshake, start_handshake } from './handshake.js'
import { create_peer, disconnect, reconnect } from './peer.js'
import { handle_message as handle_inbound } from './session-inbound.js'
import {
  ping as out_ping,
  send_ack as out_send_ack,
  send_clipboard_data as out_send_clipboard_data,
  send_clipboard_offer as out_send_clipboard_offer,
  send_clipboard_request as out_send_clipboard_request,
  send_frame as out_send_frame,
  send_frame_encoded as out_send_frame_encoded,
  send_input as out_send_input,
  send_window_list as out_send_window_list,
  send_window_update as out_send_window_update,
  snapshot as out_snapshot,
  subscribe as out_subscribe,
  unsubscribe as out_unsubscribe,
} from './session-outbound.js'
import { create_source } from './source.js'
import { create_proxy } from './proxy.js'
import { create_input } from './input.js'
import { create_clipboard_service } from './clipboard-service.js'

const the_error = (error) => error
const the_noop = () => {}
const fail = (errors, extra = {}) => ({ ok: false, errors, ...extra })
const as_errors = (value) => (Array.isArray(value) ? value : [String(value ?? 'error')])

const add_handler = (state, event, handler) => {
  if (typeof handler !== 'function') return the_noop
  if (!state.handlers.has(event)) state.handlers.set(event, new Set())
  state.handlers.get(event).add(handler)
  return () => state.handlers.get(event)?.delete(handler)
}

const emit = (state, event, value) => {
  const set = state.handlers.get(event)
  if (set === undefined) return
  for (const handler of [...set]) {
    const result = handler(value)
    if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
      result.catch(the_error)
    }
  }
}

const enqueue = (state, task) => {
  const run = () => Promise.resolve().then(task).catch((error) => handle_task_error(state, error))
  state.processing = state.processing.then(run, run)
  return state.processing
}

const handle_task_error = async (state, error) => {
  const message = error instanceof Error ? error.message : String(error)
  return fail_session(state, [message], { code: 'error' })
}

const next_sequence = (state) => {
  const sequence = state.sequence
  state.sequence = (sequence + 1) >>> 0
  return sequence
}

const send_control = (state, message) => {
  if (state.closed) return new Error('mesh session: closed')
  const sequence = state.sequence
  const result = state.connection.send({ ...message, sequence })
  if (result instanceof Error) return result
  state.sequence = next_sequence(state)
  return null
}


const send_error = (state, code, message) => {
  if (state.closed) return
  send_control(state, error_message({ code, message }))
}

const reject = (state, kind, errors, code = kind) => {
  const list = as_errors(errors)
  send_error(state, code, list.join('; '))
  emit(state, 'rejected', { kind, errors: list, peer: state.peer.id })
  return fail(list)
}

const OUTBOUND = Object.freeze({ send_control, emit })
const INBOUND = Object.freeze({
  emit,
  send_control,
  reject,
  send_ack: (state, window, serial, kind = 'paint') => out_send_ack(state, window, serial, kind, OUTBOUND),
  send_frame: (state, frame) => out_send_frame_encoded(state, frame, OUTBOUND),
})

const close_connection = (state) => {
  if (state.closed) return
  Promise.resolve()
    .then(() => state.connection.close({ drain: true, timeout_ms: 200 }))
    .catch(the_noop)
}

const fail_session = async (state, errors, options = {}) => {
  const list = as_errors(errors)
  if (state.phase === 'failed' || state.closed) return fail(list)
  state.phase = 'failed'
  state.last_error = list[0]
  if (options.code !== undefined) send_error(state, options.code, list[0])
  emit(state, 'error', { errors: list, peer: state.peer.id, remote: options.remote ?? null })
  close_connection(state)
  return fail(list)
}

const HANDSHAKE_TYPES = new Set([
  MESSAGE_TYPES.HELLO,
  MESSAGE_TYPES.CHALLENGE,
  MESSAGE_TYPES.AUTH,
  MESSAGE_TYPES.WELCOME,
  MESSAGE_TYPES.ERROR,
])

const make_handshake = (state, token) => create_handshake({
  role: state.role,
  id: state.id,
  display: state.display,
  token,
  caps: state.local_caps,
  random: state.random,
  subtle: state.subtle,
  seen_nonces: state.seen_nonces,
})

const start_session = async (state) => {
  if (state.closed) return fail(['mesh session: closed'])
  if (state.phase !== 'init') return fail(['mesh session: already started'])
  if (state.role === 'server') {
    state.phase = 'await_hello'
    return { ok: true, phase: state.phase }
  }
  state.handshake = make_handshake(state, state.token)
  state.phase = 'handshake'
  const started = start_handshake(state.handshake)
  if (!started.ok) return fail_session(state, started.errors, { code: 'handshake' })
  if (started.send !== null && started.send !== undefined) {
    const error = send_control(state, started.send)
    if (error !== null) return fail_session(state, [error.message], { code: 'handshake' })
  }
  return { ok: true, phase: state.phase }
}

const handle_handshake_frame = async (state, raw) => {
  const parsed = parse_message(raw)
  if (!parsed.ok) return fail_session(state, parsed.errors, { code: 'protocol' })
  const message = parsed.message
  if (state.discard_stale && !HANDSHAKE_TYPES.has(message.type)) return { ok: true, ignored: true }
  if (state.role === 'server' && state.handshake === null) {
    const prepared = prepare_server_handshake(state, message)
    if (prepared instanceof Error || prepared?.ok === false) return fail_session(state, as_errors(prepared.errors ?? prepared.message), { code: 'auth' })
  }
  if (state.handshake === null) return fail_session(state, ['handshake has not started'], { code: 'handshake' })
  const result = await receive_handshake(state.handshake, raw)
  if (!result.ok) return fail_session(state, result.errors, { code: 'handshake', remote: result.remote ?? null })
  if (result.send !== null && result.send !== undefined) {
    const error = send_control(state, result.send)
    if (error !== null) return fail_session(state, [error.message], { code: 'handshake' })
  }
  if (!result.done) return { ok: true, phase: state.phase }
  return on_ready(state, result)
}

const prepare_server_handshake = (state, message) => {
  if (message.type !== MESSAGE_TYPES.HELLO) {
    return fail([`unexpected ${message_type_name(message.type)} while awaiting HELLO`])
  }
  const peer_id = message.metadata.id
  const selected = state.resolve_token === null ? state.token : state.resolve_token(peer_id)
  if (selected instanceof Error) return fail([selected.message])
  if (selected === null || selected === undefined || selected === '') return fail([`unknown peer ${peer_id}`])
  state.handshake = make_handshake(state, selected)
  state.phase = 'handshake'
  return { ok: true, peer_id }
}

const clean_windows = (raw) => {
  if (!Array.isArray(raw)) return []
  const windows = []
  for (const item of raw) {
    const checked = validate_window_meta(item)
    if (checked.ok) windows.push(checked.window)
  }
  return windows
}

const list_source_windows = async (state, peer_id) => {
  if (state.source === null || typeof state.source.list_windows !== 'function') return []
  const raw = await Promise.resolve().then(() => state.source.list_windows({ peer: peer_id })).catch(the_error)
  return raw instanceof Error ? [] : clean_windows(raw)
}

const policy_for = (state, peer_id) => {
  const base = { allow_input: state.options_allow_input, allow_clipboard: state.options_allow_clipboard }
  if (state.policy_for === null) return base
  const resolved = state.policy_for(peer_id)
  if (resolved instanceof Error) return { error: resolved }
  return { ...base, ...(resolved ?? {}) }
}

const on_ready = async (state, result) => {
  const peer_id = result.session?.peer?.id ?? state.handshake?.clientId ?? state.handshake?.peerId ?? ''
  if (typeof peer_id !== 'string' || peer_id === '') return fail_session(state, ['handshake did not identify the peer'], { code: 'protocol' })
  if (state.role === 'client' && state.expected_peer_id !== null && peer_id !== state.expected_peer_id) {
    return fail_session(state, [`peer id mismatch: expected ${state.expected_peer_id}, got ${peer_id}`], { code: 'protocol' })
  }
  const policy = policy_for(state, peer_id)
  if (policy.error instanceof Error) return fail_session(state, [policy.error.message], { code: 'policy' })
  state.peer.id = peer_id
  state.peer.connected = true
  state.peer.allowInput = policy.allow_input === true
  state.peer.allowClipboard = policy.allow_clipboard === true
  state.caps = Array.isArray(result.caps) ? [...result.caps] : []
  state.sessionInfo = result.session ?? null
  state.phase = 'ready'
  state.discard_stale = false
  state.last_error = null
  const clipboard_allowed = state.peer.allowClipboard && state.caps.includes(CAP_CLIPBOARD)
  if (typeof state.clipboard.allow_peer === 'function') state.clipboard.allow_peer(peer_id, clipboard_allowed)
  const windows = await list_source_windows(state, peer_id)
  const sent = send_control(state, window_list_message({ windows }))
  if (sent instanceof Error) return fail_session(state, [sent.message], { code: 'transport' })
  emit(state, 'ready', { peer: peer_id, role: state.role, caps: [...state.caps], session: state.sessionInfo })
  return { ok: true, phase: state.phase, peer: peer_id, caps: [...state.caps] }
}

const handle_frame = async (state, frame) => {
  if (state.phase === 'failed' || state.phase === 'closed') return
  if (state.handshake === null || !state.handshake.done) return handle_handshake_frame(state, frame)
  const parsed = parse_message(frame)
  if (!parsed.ok) return reject(state, 'message', parsed.errors, 'protocol')
  return handle_inbound(state, parsed.message, INBOUND)
}

const handle_connection_close = (state, info) => {
  if (state.closed) return
  state.closed = true
  if (state.phase !== 'failed') state.phase = 'closed'
  disconnect(state.peer)
  emit(state, 'close', { peer: state.peer.id, reason: info?.reason ?? 'closed' })
}

const handle_connection_error = (state, error) => {
  const message = error instanceof Error ? error.message : String(error)
  state.last_error = message
  emit(state, 'error', { peer: state.peer.id, errors: [message], transport: true })
}

const reset = async (state) => {
  if (state.connection.closed === true) return fail(['mesh session: connection is closed'])
  reconnect(state.peer)
  state.peer.id = state.expected_peer_id ?? state.peer.id
  state.views.clear()
  state.remote_windows = new Map()
  state.caps = []
  state.sessionInfo = null
  state.handshake = null
  state.sequence = 0
  state.last_error = null
  state.last_pong = null
  state.discard_stale = true
  state.phase = 'init'
  state.closed = false
  emit(state, 'reset', { peer: state.peer.id, role: state.role })
  return start_session(state)
}

const normalize_input = (input) => {
  if (input === null || input === undefined) return create_input()
  if (typeof input === 'function') return { inject: input }
  return input
}

export const create_session = (options = {}) => {
  const role = options.role
  if (role !== 'client' && role !== 'server') return new Error('mesh session: role must be client or server')
  if (options.connection === null || typeof options.connection?.send !== 'function') {
    return new Error('mesh session: connection with send() is required')
  }
  const connection = options.connection
  const state = {
    role,
    id: options.id ?? 'dominux',
    display: options.display ?? ':1',
    local_caps: Array.isArray(options.caps) ? [...options.caps] : [...CAPABILITIES],
    caps: [],
    discard_stale: false,
    token: options.token ?? null,
    resolve_token: typeof options.resolve_token === 'function' ? options.resolve_token : null,
    policy_for: typeof options.policy_for === 'function' ? options.policy_for : null,
    expected_peer_id: typeof options.expected_peer_id === 'string' ? options.expected_peer_id : null,
    options_allow_input: options.allow_input === true,
    options_allow_clipboard: options.allow_clipboard === true,
    source: options.source ?? create_source(),
    proxy: options.proxy ?? create_proxy(),
    input: normalize_input(options.input),
    clipboard: options.clipboard ?? create_clipboard_service(),
    auto_ack: options.auto_ack !== false,
    random: options.random,
    subtle: options.subtle,
    seen_nonces: options.seen_nonces instanceof Set ? options.seen_nonces : new Set(options.seen_nonces ?? []),
    connection,
    phase: 'init',
    handshake: null,
    sessionInfo: null,
    peer: create_peer({ id: options.expected_peer_id ?? '', transport: connection }),
    views: new Map(),
    remote_windows: new Map(),
    sequence: 0,
    processing: Promise.resolve(),
    closed: false,
    last_error: null,
    last_ping: null,
    last_pong: null,
    handlers: new Map(),
  }
  if (connection.closed === true) {
    state.closed = true
    state.phase = 'closed'
  }
  connection.on_message((frame) => enqueue(state, () => handle_frame(state, frame)))
  connection.on_close((info) => enqueue(state, () => handle_connection_close(state, info)))
  connection.on_error((error) => enqueue(state, () => handle_connection_error(state, error)))

  return {
    get phase() { return state.phase },
    get closed() { return state.closed },
    get peer() { return state.peer },
    get caps() { return [...state.caps] },
    get info() { return state.sessionInfo },
    get views() { return [...state.views.values()].map((view) => ({ ...view })) },
    get remote_windows() { return [...state.remote_windows.values()] },
    get last_error() { return state.last_error },
    start: () => start_session(state),
    on: (event, handler) => add_handler(state, event, handler),
    send_window_list: (windows) => out_send_window_list(state, windows, OUTBOUND),
    send_window_update: (action, window) => out_send_window_update(state, action, window, OUTBOUND),
    subscribe: (window, subscribe_options) => out_subscribe(state, window, subscribe_options, OUTBOUND),
    unsubscribe: (window) => out_unsubscribe(state, window, OUTBOUND),
    send_frame: (frame) => out_send_frame(state, frame, OUTBOUND),
    send_frame_encoded: (frame) => out_send_frame_encoded(state, frame, OUTBOUND),
    send_ack: (window, serial, kind) => out_send_ack(state, window, serial, kind, OUTBOUND),
    send_input: (metadata) => out_send_input(state, metadata, OUTBOUND),
    send_clipboard_offer: (request) => out_send_clipboard_offer(state, request, OUTBOUND),
    send_clipboard_request: (request) => out_send_clipboard_request(state, request, OUTBOUND),
    send_clipboard_data: (request) => out_send_clipboard_data(state, request, OUTBOUND),
    ping: (id) => out_ping(state, id, OUTBOUND),
    reset: () => reset(state),
    close: async () => {
      if (state.closed) return
      await connection.close({ drain: true })
      await state.processing
    },
    snapshot: () => out_snapshot(state),
  }
}
