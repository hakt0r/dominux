import {
  MESSAGE_TYPES,
  frame as make_frame,
  message_type_name,
  paint_ack,
  parse_message,
  pong,
  subscribe as make_subscribe,
  unsubscribe as make_unsubscribe,
  window_ack,
} from './protocol.js'

export const create_peer = (options = {}) => ({
  id: options.id ?? '',
  transport: options.transport ?? null,
  connected: options.connected !== false,
  allowInput: options.allow_input === true,
  allowClipboard: options.allow_clipboard === true,
  sequence: 0,
  subscriptions: new Map(),
  lastError: null,
})

const fail = (errors, extra = {}) => ({ ok: false, errors, ...extra })

const transport_send = (peer, message) => {
  if (peer.transport === null || peer.transport === undefined) return new Error('peer transport is missing')
  const send = typeof peer.transport === 'function' ? peer.transport : peer.transport.send
  if (typeof send !== 'function') return new Error('peer transport has no send')
  const result = send(message)
  return result instanceof Error ? result : null
}

const emit = (peer, message) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const sequence = peer.sequence
  peer.sequence = (sequence + 1) >>> 0
  const stamped = { ...message, sequence }
  const error = transport_send(peer, stamped)
  if (error !== null) {
    peer.sequence = sequence
    peer.lastError = error.message
    return fail([error.message], { message: stamped, sequence })
  }
  return { ok: true, message: stamped, sequence }
}

export const send_message = (peer, raw) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const parsed = parse_message(raw)
  if (!parsed.ok) return parsed
  return emit(peer, parsed.message)
}

const subscription_record = (peer, window, options, existing) => {
  const base = existing ?? { window, mode: options.mode, clipboard: options.clipboard, outstanding: null, pending: null, lastAckSerial: null }
  base.mode = options.mode
  base.clipboard = options.clipboard
  peer.subscriptions.set(window, base)
  return base
}

export const subscribe = (peer, window, options = {}) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const parsed = parse_message(make_subscribe({ window, mode: options.mode ?? 'mirror', clipboard: options.clipboard === true }))
  if (!parsed.ok) return parsed
  const emitted = emit(peer, parsed.message)
  if (!emitted.ok) return emitted
  const existing = peer.subscriptions.get(window)
  const subscription = subscription_record(peer, window, parsed.message.metadata, existing)
  return { ok: true, sequence: emitted.sequence, message: emitted.message, subscription }
}

export const unsubscribe = (peer, window) => {
  if (!peer.connected) return fail(['peer disconnected'])
  if (!peer.subscriptions.has(window)) return fail([`window not subscribed: ${window}`])
  const parsed = parse_message(make_unsubscribe({ window }))
  if (!parsed.ok) return parsed
  const emitted = emit(peer, parsed.message)
  if (!emitted.ok) return emitted
  peer.subscriptions.delete(window)
  return { ok: true, sequence: emitted.sequence, message: emitted.message, window }
}

export const apply_subscribe = (peer, metadata = {}) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const parsed = parse_message(make_subscribe({ window: metadata.window, mode: metadata.mode, clipboard: metadata.clipboard }))
  if (!parsed.ok) return parsed
  const options = parsed.message.metadata
  const existing = peer.subscriptions.get(options.window)
  const subscription = subscription_record(peer, options.window, options, existing)
  return { ok: true, subscription, window: options.window }
}

export const apply_unsubscribe = (peer, metadata = {}) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const parsed = parse_message(make_unsubscribe({ window: metadata.window }))
  if (!parsed.ok) return parsed
  const window = parsed.message.metadata.window
  if (!peer.subscriptions.has(window)) return fail([`window not subscribed: ${window}`])
  peer.subscriptions.delete(window)
  return { ok: true, window }
}

export const send_frame = (peer, raw) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const parsed = parse_message(raw)
  if (!parsed.ok) return parsed
  if (parsed.message.type !== MESSAGE_TYPES.FRAME) return fail(['send_frame expects a FRAME message'])
  const frame = parsed.message
  const window = frame.metadata.window
  const subscription = peer.subscriptions.get(window)
  if (subscription === undefined) return fail([`window not subscribed: ${window}`])
  if (subscription.outstanding !== null) {
    subscription.pending = frame
    return { ok: true, sent: false, coalesced: true, pending: true, window, serial: frame.metadata.serial }
  }
  const emitted = emit(peer, frame)
  if (!emitted.ok) return emitted
  subscription.outstanding = { serial: frame.metadata.serial, sequence: emitted.sequence, message: emitted.message }
  return {
    ok: true,
    sent: true,
    sequence: emitted.sequence,
    message: emitted.message,
    window,
    serial: frame.metadata.serial,
  }
}

const acknowledge = (peer, metadata) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const { window, serial } = metadata
  const subscription = peer.subscriptions.get(window)
  if (subscription === undefined) return fail([`window not subscribed: ${window}`])
  if (subscription.outstanding === null) return fail(['no outstanding frame'], { window })
  if (subscription.outstanding.serial !== serial) {
    return fail([`stale ack ${serial} for ${window}`], { window, expected: subscription.outstanding.serial })
  }
  subscription.outstanding = null
  subscription.lastAckSerial = serial
  const pending = subscription.pending
  if (pending === null) return { ok: true, released: true, sent: false, window, serial }
  const emitted = emit(peer, pending)
  if (!emitted.ok) return emitted
  subscription.pending = null
  subscription.outstanding = { serial: pending.metadata.serial, sequence: emitted.sequence, message: emitted.message }
  return {
    ok: true,
    released: true,
    sent: true,
    sequence: emitted.sequence,
    message: emitted.message,
    window,
    serial: pending.metadata.serial,
  }
}

export const acknowledge_frame = (peer, metadata = {}) => {
  const errors = []
  if (typeof metadata.window !== 'string' || metadata.window === '') errors.push('window is required')
  if (!Number.isInteger(metadata.serial) || metadata.serial < 0) errors.push('serial must be a non-negative integer')
  if (errors.length > 0) return fail(errors)
  return acknowledge(peer, metadata)
}

export const receive_message = (peer, raw) => {
  if (!peer.connected) return fail(['peer disconnected'])
  const parsed = parse_message(raw)
  if (!parsed.ok) return parsed
  const message = parsed.message
  if (message.type === MESSAGE_TYPES.WINDOW_ACK || message.type === MESSAGE_TYPES.PAINT_ACK) {
    return acknowledge(peer, message.metadata)
  }
  if (message.type === MESSAGE_TYPES.PING) return send_message(peer, pong({ id: message.metadata.id }))
  return fail([`unhandled message ${message_type_name(message.type)}`])
}

export const disconnect = (peer) => {
  peer.connected = false
  for (const subscription of peer.subscriptions.values()) {
    subscription.outstanding = null
    subscription.pending = null
  }
  return peer
}

export const connect = (peer) => {
  peer.connected = true
  return peer
}

export const reconnect = (peer) => {
  peer.connected = true
  peer.sequence = 0
  peer.subscriptions = new Map()
  peer.lastError = null
  return peer
}

export const subscription_of = (peer, window) => peer.subscriptions.get(window) ?? null
export const outstanding_of = (peer, window) => peer.subscriptions.get(window)?.outstanding ?? null
export const pending_of = (peer, window) => peer.subscriptions.get(window)?.pending ?? null
export const subscribed_windows = (peer) => [...peer.subscriptions.keys()].sort()

export const ack_message = (window, serial) => window_ack({ window, serial })
export const paint_ack_message = (window, serial) => paint_ack({ window, serial })
export const frame_message = (fields) => make_frame(fields)
