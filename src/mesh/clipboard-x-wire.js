import { attempt } from '../async.js'
import { emit } from './handlers.js'
import { fail } from './result.js'
import {
  change_property_bytes,
  concat,
  EVENT_MASK,
  get_property,
  select_input,
  selection_notify_event,
  send_event,
  u32,
} from 'rt:x11/wire.js'
import { SELECTIONS, TEXT_MIMES } from './protocol.js'
export const FORMAT_8 = 8
export const FORMAT_32 = 32
export const PROPERTY_NAME = 'DOMINUX_MESH_SELECTION'
export const ATOM_NAMES = Object.freeze([
  'CLIPBOARD',
  'PRIMARY',
  'UTF8_STRING',
  'STRING',
  'TEXT',
  'text/plain;charset=utf-8',
  'INCR',
  'TARGETS',
  'ATOM',
  'CARDINAL',
  PROPERTY_NAME,
])
const encoder = new TextEncoder()
const decoder = new TextDecoder()
export const encode_text = (text) => encoder.encode(text)
export const decode_text = (bytes) => decoder.decode(bytes)
export const u32_bytes = (values) => concat(values.map((value) => u32(value)))
export const send_packet = async (state, packet) => {
  const sent = await attempt(() => state.connection.send(packet))
  return sent instanceof Error ? sent : null
}
export const notify_selection = (state, { time = 0, requestor, selection, target, property }) => {
  const event = selection_notify_event({ time, requestor, selection, target, property })
  return send_packet(state, send_event({ destination: requestor, event_mask: 0, event }))
}
export const selection_name = (state, id) => {
  for (const name of SELECTIONS) if (state.atoms[name] === id) return name
  return null
}
export const target_name = (state, id) => {
  for (const name of TEXT_MIMES) if (state.atoms[name] === id) return name
  if (state.atoms.STRING === id) return 'STRING'
  if (state.atoms.TEXT === id) return 'TEXT'
  return null
}
export const text_target = (state, name) => {
  if (TEXT_MIMES.includes(name)) return state.atoms[name] ?? 0
  if (name === 'STRING' || name === 'TEXT') return state.atoms[name] ?? 0
  return 0
}
export const cleanup_incoming = (state, property) => {
  const transfer = state.incoming.get(property)
  if (transfer !== undefined) state.incoming.delete(property)
  return transfer ?? null
}
export const write_property = (state, { window, property, type, format, data }) =>
  send_packet(state, change_property_bytes({ window, property, type, format, data }))
const chunks_bytes = (chunks) => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  return bytes
}
export const finish_incoming = (state, property, transfer) => {
  cleanup_incoming(state, property)
  const total = transfer.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  if (total > state.max_bytes) {
    const error = `clipboard text exceeds ${state.max_bytes} bytes`
    emit(state, 'error', { selection: transfer.selection, errors: [error] })
    return fail([error], { selection: transfer.selection })
  }
  const text = decode_text(chunks_bytes(transfer.chunks))
  const result = {
    ok: true,
    kind: 'data',
    selection: transfer.selection,
    mime: transfer.mime,
    text,
    bytes: total,
    incremental: true,
  }
  emit(state, 'data', result)
  return result
}
const outgoing_packet = (transfer, data) => ({
  window: transfer.requestor,
  property: transfer.property,
  type: transfer.target,
  format: FORMAT_8,
  data,
})
export const advance_outgoing = async (state, key) => {
  const transfer = state.outgoing.get(key)
  if (transfer === undefined) return null
  if (transfer.index < transfer.chunks.length) {
    const chunk = encode_text(transfer.chunks[transfer.index])
    transfer.index += 1
    const error = await write_property(state, outgoing_packet(transfer, chunk))
    if (error !== null) return fail([error.message])
    return { ok: true, kind: 'incr-chunk', index: transfer.index - 1, bytes: chunk.length }
  }
  state.outgoing.delete(key)
  const error = await write_property(state, outgoing_packet(transfer, new Uint8Array(0)))
  if (error !== null) return fail([error.message])
  return { ok: true, kind: 'incr-end' }
}
export const read_property = async (state, property) => {
  const reply = await attempt(() =>
    state.connection.roundtrip(get_property({
      window: state.window,
      property,
      type: 0,
      offset: 0,
      length: Math.ceil(state.max_bytes / 4),
    }))
  )
  if (reply instanceof Error) return reply
  if (!(reply instanceof Uint8Array) || reply.length < 32 || reply[0] !== 1) {
    return new Error('clipboard GetProperty did not return a reply')
  }
  return reply
}
export const select_property_events = (state, window) =>
  send_packet(state, select_input(window, EVENT_MASK.PROPERTY_CHANGE))
