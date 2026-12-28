// session-outbound — locally initiated post-handshake messages: window
// updates, subscriptions, frames/acks, input, clipboard, ping and snapshot.

import {
  CAP_CLIPBOARD,
  clipboard_data,
  clipboard_offer,
  clipboard_request,
  input as input_message,
  paint_ack,
  parse_message,
  ping as ping_message,
  subscribe as subscribe_message,
  unsubscribe as unsubscribe_message,
  validate_input,
  validate_window_meta,
  window_ack,
  window_list as window_list_message,
  window_message,
} from './protocol.js'
import { send_frame as send_peer_frame } from './peer.js'
import { encode_frame_payload } from './compress.js'

const fail = (errors) => ({ ok: false, errors })
const clean_windows = (raw) => {
  if (!Array.isArray(raw)) return []
  const windows = []
  for (const item of raw) {
    const checked = validate_window_meta(item)
    if (checked.ok) windows.push(checked.window)
  }
  return windows
}

const send_or_result = (state, message, ctx) => {
  const error = ctx.send_control(state, message)
  return error === null ? { ok: true } : fail([error.message])
}

export const send_window_list = (state, windows, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  return send_or_result(state, window_list_message({ windows: clean_windows(windows) }), ctx)
}

export const send_window_update = (state, action, window, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  const checked = validate_window_meta(window)
  if (!checked.ok) return checked
  return send_or_result(state, window_message({ action, window: checked.window }), ctx)
}

export const subscribe = (state, window, options = {}, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  const request = { window, mode: options.mode ?? 'mirror', clipboard: options.clipboard === true && state.caps.includes(CAP_CLIPBOARD) }
  const parsed = parse_message(subscribe_message(request))
  if (!parsed.ok) return parsed
  const error = ctx.send_control(state, parsed.message)
  if (error !== null) return fail([error.message])
  const view = state.views.get(window) ?? { window, mode: request.mode, clipboard: request.clipboard, last_serial: null, last_ack: null, frames: 0 }
  view.mode = request.mode
  view.clipboard = request.clipboard
  state.views.set(window, view)
  ctx.emit(state, 'subscribed', { peer: state.peer.id, window, view: { ...view } })
  return { ok: true, window, view }
}

export const unsubscribe = (state, window, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  if (!state.views.has(window)) return fail([`not viewing ${window}`])
  const parsed = parse_message(unsubscribe_message({ window }))
  if (!parsed.ok) return parsed
  const error = ctx.send_control(state, parsed.message)
  if (error !== null) return fail([error.message])
  state.views.delete(window)
  ctx.emit(state, 'unsubscribed', { peer: state.peer.id, window })
  return { ok: true, window }
}

export const send_frame = (state, frame, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  const result = send_peer_frame(state.peer, frame)
  if (!result.ok) return result
  if (result.sent) ctx.emit(state, 'frame_sent', { peer: state.peer.id, ...result })
  else ctx.emit(state, 'frame_coalesced', { peer: state.peer.id, ...result })
  return result
}

export const send_frame_encoded = async (state, frame, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  const encoded = await encode_frame_payload(frame, state.caps)
  if (!encoded.ok) return encoded
  const result = send_frame(state, encoded.message, ctx)
  return encoded.compressed ? { ...result, compressed: true } : result
}

export const send_ack = (state, window, serial, kind = 'paint', ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  if (typeof window !== 'string' || window === '') return fail(['window is required'])
  if (!Number.isInteger(serial) || serial < 0) return fail(['serial must be a non-negative integer'])
  const message = kind === 'window' ? window_ack({ window, serial }) : paint_ack({ window, serial })
  const error = ctx.send_control(state, message)
  if (error !== null) return fail([error.message])
  const view = state.views.get(window)
  if (view !== undefined) view.last_ack = serial
  return { ok: true, window, serial, kind }
}

export const send_input = (state, metadata, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  const checked = validate_input(metadata)
  if (!checked.ok) return checked
  if (!state.views.has(checked.metadata.window)) return fail([`not viewing ${checked.metadata.window}`])
  const error = ctx.send_control(state, input_message(checked.metadata))
  if (error !== null) return fail([error.message])
  return { ok: true, metadata: checked.metadata }
}

const clipboard_precondition = (state) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  if (!state.peer.allowClipboard || !state.caps.includes(CAP_CLIPBOARD)) return fail(['clipboard is not enabled for this session'])
  return null
}

export const send_clipboard_offer = (state, request = {}, ctx) => {
  const blocked = clipboard_precondition(state)
  if (blocked !== null) return blocked
  return send_or_result(state, clipboard_offer(request), ctx)
}

export const send_clipboard_request = (state, request = {}, ctx) => {
  const blocked = clipboard_precondition(state)
  if (blocked !== null) return blocked
  return send_or_result(state, clipboard_request(request), ctx)
}

export const send_clipboard_data = (state, request = {}, ctx) => {
  const blocked = clipboard_precondition(state)
  if (blocked !== null) return blocked
  return send_or_result(state, clipboard_data(request), ctx)
}

export const ping = (state, id = 0, ctx) => {
  if (state.phase !== 'ready') return fail(['mesh session is not ready'])
  state.last_ping = { id, at: Date.now() }
  return send_or_result(state, ping_message({ id }), ctx)
}

export const snapshot = (state) => ({
  role: state.role,
  id: state.id,
  display: state.display,
  phase: state.phase,
  closed: state.closed,
  peer: {
    id: state.peer.id,
    connected: state.peer.connected,
    allow_input: state.peer.allowInput,
    allow_clipboard: state.peer.allowClipboard,
    subscriptions: [...state.peer.subscriptions.keys()].sort(),
  },
  caps: [...state.caps],
  session: state.sessionInfo,
  remote_windows: [...state.remote_windows.values()],
  views: [...state.views.values()].map((view) => ({ ...view })),
  last_error: state.last_error,
})
