import { emit } from './handlers.js'
import { fail } from './result.js'
import { delete_property, parse_property, property_data, u32 } from 'rt:x11/wire.js'
import { TEXT_MIMES } from './protocol.js'
import {
  advance_outgoing,
  cleanup_incoming,
  decode_text,
  encode_text,
  finish_incoming,
  FORMAT_32,
  FORMAT_8,
  notify_selection,
  read_property,
  select_property_events,
  selection_name,
  send_packet,
  target_name,
  u32_bytes,
  write_property,
} from './clipboard-x-wire.js'
const EVENT_PROPERTY_NOTIFY = 28
const EVENT_SELECTION_CLEAR = 29
const EVENT_SELECTION_REQUEST = 30
const EVENT_SELECTION_NOTIFY = 31
const reply_notify = (state, event, property) =>
  notify_selection(state, {
    time: event.time,
    requestor: event.requestor,
    selection: event.selection,
    target: event.target,
    property,
  })
const reply_targets = async (state, event, local) => {
  const values = [
    state.atoms.TARGETS,
    state.atoms[local.mime] ?? 0,
    state.atoms.UTF8_STRING ?? 0,
    state.atoms.STRING ?? 0,
    state.atoms.TEXT ?? 0,
  ].filter((value) => value !== 0)
  const error = await write_property(state, {
    window: event.requestor,
    property: event.property,
    type: state.atoms.ATOM,
    format: FORMAT_32,
    data: u32_bytes(values),
  })
  if (error !== null) return fail([error.message])
  const notified = await reply_notify(state, event, event.property)
  return notified === null ? { ok: true, kind: 'targets', targets: TEXT_MIMES } : fail([notified.message])
}
const reply_inline = async (state, event, payload) => {
  const error = await write_property(state, {
    window: event.requestor,
    property: event.property,
    type: event.target,
    format: FORMAT_8,
    data: payload,
  })
  if (error !== null) return fail([error.message])
  const notified = await reply_notify(state, event, event.property)
  return notified === null ? { ok: true, kind: 'data', bytes: payload.length } : fail([notified.message])
}
const start_incr = async (state, event, local) => {
  const marker = await write_property(state, {
    window: event.requestor,
    property: event.property,
    type: state.atoms.INCR,
    format: FORMAT_32,
    data: u32(state.chunk_bytes),
  })
  if (marker !== null) return fail([marker.message])
  const selected = await select_property_events(state, event.requestor)
  if (selected !== null) return fail([selected.message])
  const notified = await reply_notify(state, event, event.property)
  if (notified !== null) return fail([notified.message])
  const key = `${event.requestor}:${event.property}`
  state.outgoing.set(key, {
    requestor: event.requestor,
    property: event.property,
    selection: event.selection,
    target: event.target,
    chunks: local.chunks,
    index: 0,
  })
  return { ok: true, kind: 'incr-start', chunks: local.chunks.length }
}
const handle_selection_request = async (state, event) => {
  const selection = selection_name(state, event.selection)
  const local = selection === null ? undefined : state.local.get(selection)
  if (!state.enabled || local === undefined) {
    const refused = await reply_notify(state, event, 0)
    if (refused !== null) return fail([refused.message])
    return fail([`selection is not owned: ${selection ?? event.selection}`])
  }
  if (event.target === state.atoms.TARGETS) return reply_targets(state, event, local)
  if (target_name(state, event.target) === null) {
    const notified = await reply_notify(state, event, 0)
    if (notified !== null) return fail([notified.message])
    return fail(['unsupported clipboard target'])
  }
  const payload = encode_text(local.text)
  return payload.length <= state.chunk_bytes ? reply_inline(state, event, payload) : start_incr(state, event, local)
}
const abort_incoming = (state, property, message) => {
  cleanup_incoming(state, property)
  return fail([message])
}
const handle_incoming_chunk = async (state, property) => {
  const transfer = state.incoming.get(property)
  if (transfer === undefined) return null
  const reply = await read_property(state, property)
  if (reply instanceof Error) return abort_incoming(state, property, reply.message)
  const parsed = parse_property(reply)
  const deleted = await send_packet(state, delete_property(state.window, property))
  if (deleted !== null) return abort_incoming(state, property, deleted.message)
  if (parsed.format !== FORMAT_8) return abort_incoming(state, property, 'INCR clipboard chunk was not 8-bit text')
  const data = property_data(reply)
  if (data.length === 0) return finish_incoming(state, property, transfer)
  transfer.chunks.push(data)
  const total = transfer.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  if (total > state.max_bytes) {
    const message = `clipboard text exceeds ${state.max_bytes} bytes`
    cleanup_incoming(state, property)
    emit(state, 'error', { selection: transfer.selection, errors: [message] })
    return fail([message], { selection: transfer.selection })
  }
  return { ok: true, kind: 'incr-chunk', received: total }
}
const start_incoming = (state, event, selection, mime) => {
  state.incoming.set(event.property, {
    selection: selection ?? 'CLIPBOARD',
    mime,
    chunks: [],
    started: Date.now(),
  })
  return { ok: true, kind: 'incr-start', selection: selection ?? 'CLIPBOARD', mime }
}
const complete_incoming = (state, selection, mime, data) => {
  if (data.length > state.max_bytes) {
    emit(state, 'error', { selection, errors: [`clipboard text exceeds ${state.max_bytes} bytes`] })
    return fail([`clipboard text exceeds ${state.max_bytes} bytes`], { selection })
  }
  const result = {
    ok: true,
    kind: 'data',
    selection: selection ?? 'CLIPBOARD',
    mime,
    text: decode_text(data),
    bytes: data.length,
    incremental: false,
  }
  emit(state, 'data', result)
  return result
}
const handle_selection_notify = async (state, event) => {
  if (event.property === 0) return fail(['selection owner refused the request'])
  const selection = selection_name(state, event.selection)
  const mime = target_name(state, event.target) ?? 'UTF8_STRING'
  const reply = await read_property(state, event.property)
  if (reply instanceof Error) return fail([reply.message])
  const parsed = parse_property(reply)
  if (parsed.type === state.atoms.INCR) {
    const deleted = await send_packet(state, delete_property(state.window, event.property))
    if (deleted !== null) return fail([deleted.message])
    return start_incoming(state, event, selection, mime)
  }
  const deleted = await send_packet(state, delete_property(state.window, event.property))
  if (deleted !== null) return fail([deleted.message])
  if (parsed.format !== FORMAT_8) return fail(['clipboard data was not 8-bit text'])
  return complete_incoming(state, selection, mime, property_data(reply))
}
const handle_property_notify = (state, event) => {
  const deleted = event.deleted === true || event.state === 1
  const key = `${event.window}:${event.atom}`
  if (event.window !== state.window) return deleted ? advance_outgoing(state, key) : null
  if (deleted) return null
  return handle_incoming_chunk(state, event.atom)
}
const handle_clear = (state, event) => {
  const selection = selection_name(state, event.selection)
  if (selection !== null) state.local.delete(selection)
  emit(state, 'clear', { selection })
  return { ok: true, kind: 'clear', selection }
}
export const handle_event = (state, event) => {
  if (event === null || typeof event !== 'object') return null
  if (event.type === EVENT_SELECTION_REQUEST) return handle_selection_request(state, event)
  if (event.type === EVENT_SELECTION_NOTIFY) return handle_selection_notify(state, event)
  if (event.type === EVENT_PROPERTY_NOTIFY) return handle_property_notify(state, event)
  if (event.type === EVENT_SELECTION_CLEAR) return handle_clear(state, event)
  return null
}
