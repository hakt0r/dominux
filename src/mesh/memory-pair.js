import { ENCODING_RAW, decode_frame, encode_frame } from './wire.js'
import { create_emitter } from './events.js'

export const DEFAULT_MAX_QUEUE_BYTES = 32 * 1024 * 1024
const ENCODE_FIELDS = (message) => ({
  type: message?.type,
  flags: message?.flags ?? 0,
  sequence: message?.sequence ?? 0,
  metadata: message?.metadata,
  payload: message?.payload ?? new Uint8Array(0),
  encoding: message?.encoding ?? ENCODING_RAW,
})
const sleep_ms = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const send_memory_frame = (endpoint, message) => {
  if (endpoint.state.closed) return new Error('mesh transport: connection is closed')
  const encoded = encode_frame(ENCODE_FIELDS(message))
  if (!encoded.ok) return new Error(`mesh transport: cannot encode frame: ${encoded.errors.join('; ')}`)
  if (endpoint.state.queued + encoded.bytes.length > endpoint.max_queue_bytes) {
    return new Error(`mesh transport: outbound queue exceeds ${endpoint.max_queue_bytes} bytes`)
  }
  endpoint.state.queued += encoded.bytes.length
  queueMicrotask(() => deliver_memory_frame(endpoint, encoded.bytes))
  return null
}

const deliver_memory_frame = (endpoint, bytes) => {
  endpoint.state.queued = Math.max(0, endpoint.state.queued - bytes.length)
  if (endpoint.state.closed) return
  const decoded = decode_frame(bytes)
  if (!decoded.ok) {
    endpoint.emit('error', new Error(`mesh transport: malformed frame: ${decoded.errors.join('; ')}`))
    return
  }
  endpoint.other.emit('message', decoded.frame)
}

const close_memory_end = async (pair, endpoint, reason) => {
  if (endpoint.state.closed) return
  endpoint.state.closed = true
  endpoint.emit('close', { reason })
  if (endpoint.other === undefined || pair.closed) return
  pair.closed = true
  if (endpoint.other.state.closed) return
  endpoint.other.state.closed = true
  endpoint.other.emit('close', { reason })
}

export const create_memory_pair = (options = {}) => {
  const pair = { closed: false }
  const make_end = (name, remote) => {
    const emitter = create_emitter()
    const state = { closed: false, queued: 0 }
    const endpoint = {
      remote,
      max_queue_bytes: options.max_queue_bytes ?? DEFAULT_MAX_QUEUE_BYTES,
      state,
      emit: emitter.emit,
      get closed() { return state.closed },
      get queued_bytes() { return state.queued },
      send: (message) => send_memory_frame(endpoint, message),
      close: async () => close_memory_end(pair, endpoint, 'closed'),
      on_message: (handler) => emitter.on('message', handler),
      on_close: (handler) => emitter.on('close', handler),
      on_error: (handler) => emitter.on('error', handler),
    }
    return endpoint
  }
  const a = make_end('a', 'b')
  const b = make_end('b', 'a')
  a.other = b
  b.other = a
  pair.a = a
  pair.b = b
  pair.close = async (close_options = {}) => {
    const reason = close_options.reason ?? 'closed'
    await Promise.all([close_memory_end(pair, a, reason), close_memory_end(pair, b, reason)])
  }
  pair.disconnect = (side = 'b', reason = 'closed') => close_memory_end(pair, side === 'a' ? a : b, reason)
  pair.flush = () => sleep_ms(5)
  return pair
}
