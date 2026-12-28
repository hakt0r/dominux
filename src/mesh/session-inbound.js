// session-inbound — routing of post-handshake DMSH messages into source,
// proxy, input and clipboard adapters plus ack/backpressure events.

import {
  CAP_CLIPBOARD,
  MESSAGE_TYPES,
  clipboard_data,
  message_type_name,
  pong as pong_message,
  validate_window_meta,
  window_message,
} from './protocol.js'
import { acknowledge_frame, apply_subscribe, apply_unsubscribe } from './peer.js'
import { decode_frame_payload } from './compress.js'

const the_error = (error) => error
const fail = (errors, extra = {}) => ({ ok: false, errors, ...extra })

const handle_window_list = (state, message, ctx) => {
  const windows = message.metadata.windows
  state.remote_windows = new Map(windows.map((item) => [item.window, item]))
  ctx.emit(state, 'window_list', { peer: state.peer.id, windows })
  return { ok: true, windows }
}

const handle_window = async (state, message, ctx) => {
  const { action, window } = message.metadata
  if (action === 'remove') {
    state.remote_windows.delete(window.window)
    state.views.delete(window.window)
  } else {
    state.remote_windows.set(window.window, window)
  }
  const current = typeof state.proxy?.get === 'function' ? state.proxy.get(window.window) : null
  if (current !== null && current !== undefined) {
    if (action === 'remove') await Promise.resolve().then(() => state.proxy.close({ window: window.window })).catch(the_error)
    else if (typeof state.proxy.update === 'function') await Promise.resolve().then(() => state.proxy.update({ meta: window, peer: state.peer.id })).catch(the_error)
  }
  ctx.emit(state, 'window', { peer: state.peer.id, action, window })
  return { ok: true, action, window }
}

const handle_subscribe = async (state, message, ctx) => {
  const metadata = message.metadata
  const peer_id = state.peer.id
  const allowed = await can_subscribe(state, metadata.window, peer_id)
  if (!allowed) return ctx.reject(state, 'subscribe', [`window not available: ${metadata.window}`], 'subscribe')
  const recorded = apply_subscribe(state.peer, metadata)
  if (!recorded.ok) return ctx.reject(state, 'subscribe', recorded.errors, 'subscribe')
  const result = typeof state.source.subscribe === 'function'
    ? await Promise.resolve()
      .then(() => state.source.subscribe({ ...metadata, peer: peer_id, send_frame: (frame) => ctx.send_frame(state, frame) }))
      .catch(the_error)
    : { ok: true }
  if (result instanceof Error || !result || result.ok === false) {
    apply_unsubscribe(state.peer, { window: metadata.window })
    return ctx.reject(state, 'subscribe', result?.errors ?? result?.message ?? ['subscribe failed'], 'subscribe')
  }
  if (result.meta !== undefined && result.meta !== null) {
    const checked = validate_window_meta(result.meta)
    if (checked.ok) ctx.send_control(state, window_message({ action: 'add', window: checked.window }))
  }
  if (result.frame !== undefined && result.frame !== null) await ctx.send_frame(state, result.frame)
  ctx.emit(state, 'subscribe', { peer: peer_id, ...metadata })
  return { ok: true, window: metadata.window, subscription: recorded.subscription }
}

const can_subscribe = async (state, window, peer_id) => {
  if (state.source === null || typeof state.source.can_subscribe !== 'function') return true
  const result = await Promise.resolve().then(() => state.source.can_subscribe(window, { peer: peer_id })).catch(() => false)
  return result === true
}

const handle_unsubscribe = async (state, message, ctx) => {
  const window = message.metadata.window
  const removed = apply_unsubscribe(state.peer, { window })
  if (!removed.ok) return ctx.reject(state, 'unsubscribe', removed.errors, 'unsubscribe')
  await Promise.resolve().then(() => state.source.unsubscribe?.({ window, peer: state.peer.id })).catch(the_error)
  ctx.emit(state, 'unsubscribe', { peer: state.peer.id, window })
  return { ok: true, window }
}

const handle_frame_message = async (state, message, ctx) => {
  const decoded = await decode_frame_payload(message, state.caps)
  if (!decoded.ok) return ctx.reject(state, 'frame', decoded.errors, 'frame')
  const frame = decoded.message
  const meta = frame.metadata
  const view = state.views.get(meta.window)
  if (view === undefined) return ctx.reject(state, 'frame', [`not subscribed to ${meta.window}`], 'frame')
  view.last_serial = meta.serial
  view.frames += 1
  const presented = await Promise.resolve()
    .then(() => state.proxy.present?.(frame) ?? { ok: true, ack: true })
    .catch(the_error)
  if (presented instanceof Error || (presented && presented.ok === false)) {
    ctx.emit(state, 'frame', { peer: state.peer.id, frame, presented })
    return ctx.reject(state, 'frame', presented?.errors ?? presented?.message ?? ['present failed'], 'frame')
  }
  ctx.emit(state, 'frame', { peer: state.peer.id, frame, presented })
  if (state.auto_ack && presented?.ack !== false) ctx.send_ack(state, meta.window, meta.serial, 'paint')
  return { ok: true, window: meta.window, serial: meta.serial }
}

const handle_ack = (state, message, ctx) => {
  const acked = acknowledge_frame(state.peer, message.metadata)
  ctx.emit(state, 'ack', { peer: state.peer.id, ...acked })
  if (!acked.ok) ctx.emit(state, 'rejected', { kind: 'ack', errors: acked.errors, peer: state.peer.id })
  return acked
}

const handle_input = async (state, message, ctx) => {
  const metadata = message.metadata
  const subscribed = state.peer.subscriptions.has(metadata.window)
  const available = await window_available(state, metadata.window)
  if (!state.peer.allowInput || !subscribed || !available) {
    const errors = [`input rejected for ${metadata.window}`]
    ctx.emit(state, 'input_rejected', { peer: state.peer.id, metadata, errors })
    return ctx.reject(state, 'input', errors, 'input')
  }
  const injected = await Promise.resolve().then(() => state.input.inject(metadata)).catch(the_error)
  if (injected instanceof Error || (injected && injected.ok === false)) {
    const errors = injected?.errors ?? injected?.message ?? ['input rejected']
    ctx.emit(state, 'input_rejected', { peer: state.peer.id, metadata, errors })
    return ctx.reject(state, 'input', errors, 'input')
  }
  ctx.emit(state, 'input', { peer: state.peer.id, metadata: injected.metadata ?? metadata, result: injected })
  return { ok: true, metadata: injected.metadata ?? metadata }
}

const window_available = async (state, window) => {
  if (state.source === null || typeof state.source.meta !== 'function') return true
  const meta = await Promise.resolve().then(() => state.source.meta(window, { peer: state.peer.id })).catch(() => null)
  return meta !== null && !(meta instanceof Error)
}

const clipboard_allowed = (state) => state.peer.allowClipboard && state.caps.includes(CAP_CLIPBOARD)

const handle_clipboard = async (state, message, ctx) => {
  if (!clipboard_allowed(state)) return ctx.reject(state, 'clipboard', [`clipboard is not allowed for peer ${state.peer.id}`], 'clipboard')
  const metadata = message.metadata
  const kind = message_type_name(message.type)
  const handler = message.type === MESSAGE_TYPES.CLIPBOARD_OFFER
    ? state.clipboard.on_offer
    : message.type === MESSAGE_TYPES.CLIPBOARD_REQUEST
      ? state.clipboard.on_request
      : state.clipboard.on_data
  const result = await Promise.resolve()
    .then(() => (typeof handler === 'function' ? handler.call(state.clipboard, { peer: state.peer.id, ...metadata }) : { ok: true }))
    .catch(the_error)
  if (result instanceof Error || !result || result.ok === false) {
    return ctx.reject(state, 'clipboard', result?.errors ?? result?.message ?? ['clipboard relay failed'], 'clipboard')
  }
  if (message.type === MESSAGE_TYPES.CLIPBOARD_REQUEST && typeof result.data === 'string') {
    ctx.send_control(state, clipboard_data({ selection: metadata.selection, mime: result.mime ?? metadata.mime, data: result.data }))
  }
  ctx.emit(state, 'clipboard', { peer: state.peer.id, kind, metadata, result })
  return result
}

const handle_ping = (state, message, ctx) => {
  ctx.send_control(state, pong_message({ id: message.metadata.id }))
  ctx.emit(state, 'ping', { peer: state.peer.id, id: message.metadata.id })
  return { ok: true, id: message.metadata.id }
}

const handle_pong = (state, message, ctx) => {
  state.last_pong = { id: message.metadata.id, at: Date.now() }
  ctx.emit(state, 'pong', { peer: state.peer.id, id: message.metadata.id })
  return { ok: true, id: message.metadata.id }
}

const handle_error = (state, message, ctx) => {
  state.last_error = message.metadata.message
  ctx.emit(state, 'error', { peer: state.peer.id, code: message.metadata.code, message: message.metadata.message, remote: true })
  return fail([message.metadata.message], { remote: message.metadata })
}

export const handle_message = async (state, message, ctx) => {
  const type = message.type
  if (type === MESSAGE_TYPES.WINDOW_LIST) return handle_window_list(state, message, ctx)
  if (type === MESSAGE_TYPES.WINDOW) return handle_window(state, message, ctx)
  if (type === MESSAGE_TYPES.SUBSCRIBE) return handle_subscribe(state, message, ctx)
  if (type === MESSAGE_TYPES.UNSUBSCRIBE) return handle_unsubscribe(state, message, ctx)
  if (type === MESSAGE_TYPES.FRAME) return handle_frame_message(state, message, ctx)
  if (type === MESSAGE_TYPES.WINDOW_ACK || type === MESSAGE_TYPES.PAINT_ACK) return handle_ack(state, message, ctx)
  if (type === MESSAGE_TYPES.INPUT) return handle_input(state, message, ctx)
  if (type === MESSAGE_TYPES.CLIPBOARD_OFFER || type === MESSAGE_TYPES.CLIPBOARD_REQUEST || type === MESSAGE_TYPES.CLIPBOARD_DATA) {
    return handle_clipboard(state, message, ctx)
  }
  if (type === MESSAGE_TYPES.PING) return handle_ping(state, message, ctx)
  if (type === MESSAGE_TYPES.PONG) return handle_pong(state, message, ctx)
  if (type === MESSAGE_TYPES.ERROR) return handle_error(state, message, ctx)
  return ctx.reject(state, 'protocol', [`unexpected ${message_type_name(type)} after handshake`], 'protocol')
}
