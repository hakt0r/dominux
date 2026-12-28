import { AVDTP_ERROR, AVDTP_MESSAGE_TYPE, AVDTP_SIGNAL, STREAM_STATE } from './constants.js'
import {
  as_bytes, concat_bytes, create_signal_reassembler, decode_capabilities, decode_seps, encode_signal, seid_byte,
} from './avdtp_codec.js'
import { EMPTY, avdtp_error, capability_bytes, noop } from './avdtp_common.js'

const TRANSITIONS = Object.freeze({
  [AVDTP_SIGNAL.OPEN]: { from: [STREAM_STATE.CONFIGURED], to: STREAM_STATE.OPEN },
  [AVDTP_SIGNAL.START]: { from: [STREAM_STATE.OPEN], to: STREAM_STATE.STREAMING },
  [AVDTP_SIGNAL.SUSPEND]: { from: [STREAM_STATE.STREAMING], to: STREAM_STATE.OPEN },
  [AVDTP_SIGNAL.CLOSE]: {
    from: [STREAM_STATE.CONFIGURED, STREAM_STATE.OPEN, STREAM_STATE.STREAMING], to: STREAM_STATE.IDLE,
  },
  [AVDTP_SIGNAL.ABORT]: {
    from: [STREAM_STATE.IDLE, STREAM_STATE.CONFIGURED, STREAM_STATE.OPEN, STREAM_STATE.STREAMING],
    to: STREAM_STATE.IDLE,
  },
})

export const create_avdtp_client = ({
  channel = null,
  send = null,
  now = Date.now,
  timeout_ms = 1000,
  label = 0,
  wait = null,
} = {}) => {
  const pending = new Map()
  const states = new Map()
  const reassembler = create_signal_reassembler()
  let next_label = label & 0x0f
  let off = null

  const send_packet = async (bytes) => {
    const writer = typeof send === 'function' ? send : (typeof channel?.send === 'function' ? channel.send.bind(channel) : null)
    if (writer === null) return new Error('avdtp: no transport')
    return Promise.resolve().then(() => writer(bytes)).catch((error) => error)
  }

  const settle_pending = (message) => {
    const entry = pending.get(message.label)
    if (entry === undefined) return null
    pending.delete(message.label)
    if (message.message_type === AVDTP_MESSAGE_TYPE.ACCEPT) {
      entry.resolve({ accept: true, payload: message.payload, signal: message.signal })
      return entry
    }
    const code = message.payload.length > 0
      ? message.payload[0]
      : (message.message_type === AVDTP_MESSAGE_TYPE.GENERAL_REJECT
        ? AVDTP_ERROR.NOT_SUPPORTED_COMMAND
        : AVDTP_ERROR.BAD_PAYLOAD_FORMAT)
    const error = avdtp_error(code, `avdtp: ${message.signal} rejected (0x${code.toString(16)})`)
    error.signal = message.signal
    error.message_type = message.message_type
    entry.resolve(error)
    return entry
  }

  const on_data = (chunk) => {
    const bytes = as_bytes(chunk)
    if (bytes === null) return null
    const message = reassembler(bytes)
    if (message instanceof Error || message === null) return message
    return settle_pending(message)
  }

  if (channel !== null && typeof channel.on_data === 'function') off = channel.on_data(on_data)

  const next_transaction = () => {
    for (let count = 0; count < 16; count += 1) {
      const candidate = next_label
      next_label = (next_label + 1) & 0x0f
      if (![...pending.values()].some((entry) => entry.label === candidate)) return candidate
    }
    return next_label
  }

  const request = (signal, payload = EMPTY, options = {}) => {
    const transaction = next_transaction()
    const timeout = Number.isFinite(Number(options.timeout_ms)) ? Number(options.timeout_ms) : timeout_ms
    const { promise, resolve } = Promise.withResolvers()
    promise.catch(noop)
    const entry = {
      label: transaction,
      signal,
      resolve,
      settled: false,
      deadline: now() + timeout,
    }
    const settle = entry.resolve
    entry.resolve = (value) => {
      if (entry.settled) return
      entry.settled = true
      settle(value)
    }
    pending.set(transaction, entry)
    const bytes = encode_signal({
      label: transaction,
      message_type: AVDTP_MESSAGE_TYPE.COMMAND,
      signal,
      payload: payload instanceof Uint8Array ? payload : Uint8Array.from(payload ?? []),
    })
    void send_packet(bytes).then((sent) => {
      if (sent instanceof Error) {
        if (pending.get(transaction) === entry) pending.delete(transaction)
        entry.resolve(sent)
      }
    })
    return promise
  }

  const state_of = (seid) => states.get(Number(seid) & 0x3f) ?? STREAM_STATE.IDLE

  const expected_state = (signal, seid) => {
    const transition = TRANSITIONS[signal]
    if (transition === undefined) return null
    if (!transition.from.includes(state_of(seid))) {
      return avdtp_error(AVDTP_ERROR.INVALID_STATE, `avdtp: invalid transition for SEID ${seid} in ${state_of(seid)}`)
    }
    return null
  }

  const command = async (signal, seid, options = {}) => {
    const invalid = expected_state(signal, seid)
    if (invalid instanceof Error) return invalid
    const result = await request(signal, Uint8Array.of(seid_byte(seid)), options)
    if (result instanceof Error) return result
    states.set(Number(seid) & 0x3f, TRANSITIONS[signal].to)
    return null
  }

  const discover = async (options = {}) => {
    const result = await request(AVDTP_SIGNAL.DISCOVER, EMPTY, options)
    if (result instanceof Error) return result
    return decode_seps(result.payload)
  }

  const get_capabilities = async (seid, options = {}) => {
    const signal = options.all === true ? AVDTP_SIGNAL.GET_ALL_CAPABILITIES : AVDTP_SIGNAL.GET_CAPABILITIES
    const result = await request(signal, Uint8Array.of(seid_byte(seid)), options)
    if (result instanceof Error) return result
    return decode_capabilities(result.payload)
  }

  const get_configuration = async (seid, options = {}) => {
    const result = await request(AVDTP_SIGNAL.GET_CONFIGURATION, Uint8Array.of(seid_byte(seid)), options)
    if (result instanceof Error) return result
    return decode_capabilities(result.payload)
  }

  const set_configuration = async ({ acp_seid, int_seid, capabilities }, options = {}) => {
    if (state_of(acp_seid) !== STREAM_STATE.IDLE) {
      return avdtp_error(AVDTP_ERROR.INVALID_STATE, 'avdtp: stream is not idle')
    }
    const caps = capability_bytes(capabilities)
    if (caps instanceof Error) return caps
    const payload = concat_bytes([Uint8Array.of(seid_byte(acp_seid), seid_byte(int_seid)), caps])
    const result = await request(AVDTP_SIGNAL.SET_CONFIGURATION, payload, options)
    if (result instanceof Error) return result
    states.set(Number(acp_seid) & 0x3f, STREAM_STATE.CONFIGURED)
    return null
  }

  const reconfigure = async ({ seid, capabilities }, options = {}) => {
    if (state_of(seid) !== STREAM_STATE.OPEN) {
      return avdtp_error(AVDTP_ERROR.INVALID_STATE, 'avdtp: only an open stream can be reconfigured')
    }
    const payload = concat_bytes([Uint8Array.of(seid_byte(seid)), capability_bytes(capabilities)])
    const result = await request(AVDTP_SIGNAL.RECONFIGURE, payload, options)
    return result instanceof Error ? result : null
  }

  const tick = async (at = now()) => {
    if (channel !== null && typeof channel.pump === 'function') {
      await Promise.resolve().then(() => channel.pump()).catch(noop)
    }
    let expired = 0
    for (const [transaction, entry] of [...pending]) {
      if (at < entry.deadline) continue
      pending.delete(transaction)
      const error = avdtp_error(AVDTP_ERROR.TIMEOUT, `avdtp: ${entry.signal} timed out`)
      error.signal = entry.signal
      entry.resolve(error)
      expired += 1
    }
    return expired
  }

  const close = () => {
    if (typeof off === 'function') off()
    off = null
    for (const [transaction, entry] of [...pending]) {
      pending.delete(transaction)
      entry.resolve(avdtp_error(AVDTP_ERROR.ABORT, 'avdtp: session closed'))
    }
    if (channel !== null && typeof channel.close === 'function') return Promise.resolve().then(() => channel.close()).catch(noop)
    return Promise.resolve()
  }

  return {
    on_data,
    request,
    discover,
    get_capabilities,
    get_all_capabilities: (seid, options = {}) => get_capabilities(seid, { ...options, all: true }),
    get_configuration,
    set_configuration,
    reconfigure,
    open: (seid, options) => command(AVDTP_SIGNAL.OPEN, seid, options),
    start: (seid, options) => command(AVDTP_SIGNAL.START, seid, options),
    suspend: (seid, options) => command(AVDTP_SIGNAL.SUSPEND, seid, options),
    close_stream: (seid, options) => command(AVDTP_SIGNAL.CLOSE, seid, options),
    abort: (seid, options) => command(AVDTP_SIGNAL.ABORT, seid, options),
    state: state_of,
    pending: () => pending.size,
    tick,
    close,
    get reassembler() {
      return reassembler
    },
    wait: typeof wait === 'function' ? wait : null,
  }
}
