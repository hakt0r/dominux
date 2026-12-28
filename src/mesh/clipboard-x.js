// clipboard-x — X11 selection owner/requestor for mesh text clipboard: direct
// properties, INCR chunking on both sides, opt-in and byte caps.

import {
  EVENT_MASK,
  change_property_bytes,
  concat,
  convert_selection,
  delete_property,
  get_property,
  get_selection_owner,
  parse_property,
  property_data,
  select_input,
  selection_owner,
  selection_notify_event,
  send_event,
  set_selection_owner,
  u32,
} from 'rt:x11/wire.js'
import { SELECTIONS, TEXT_MIMES } from './protocol.js'
import { INCR_CHUNK_BYTES, MAX_CLIPBOARD_BYTES, clipboard_chunks, text_bytes } from './clipboard.js'
import { intern_names } from './x-windows.js'

const the_error = (error) => error
const EVENT_PROPERTY_NOTIFY = 28
const EVENT_SELECTION_CLEAR = 29
const EVENT_SELECTION_REQUEST = 30
const EVENT_SELECTION_NOTIFY = 31
const FORMAT_8 = 8
const FORMAT_32 = 32
const PROPERTY_NAME = 'DOMINUX_MESH_SELECTION'
const ATOM_NAMES = Object.freeze([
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
const fail = (errors, extra = {}) => ({ ok: false, errors: Array.isArray(errors) ? errors : [String(errors)], ...extra })
const u32_bytes = (values) => concat(values.map((value) => u32(value)))
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const add_handler = (state, event, handler) => {
  if (typeof handler !== 'function') return () => {}
  if (!state.handlers.has(event)) state.handlers.set(event, new Set())
  state.handlers.get(event).add(handler)
  return () => state.handlers.get(event)?.delete(handler)
}

const emit = (state, event, value) => {
  const set = state.handlers.get(event)
  if (set === undefined) return
  for (const handler of [...set]) handler(value)
}

const send_packet = async (state, packet) => {
  const sent = await Promise.resolve().then(() => state.connection.send(packet)).catch(the_error)
  return sent instanceof Error ? sent : null
}

const notify_selection = (state, { time = 0, requestor, selection, target, property }) => {
  const event = selection_notify_event({ time, requestor, selection, target, property })
  return send_packet(state, send_event({ destination: requestor, event_mask: 0, event }))
}

const selection_name = (state, id) => {
  for (const name of SELECTIONS) if (state.atoms[name] === id) return name
  return null
}

const target_name = (state, id) => {
  for (const name of TEXT_MIMES) if (state.atoms[name] === id) return name
  if (state.atoms.STRING === id) return 'STRING'
  if (state.atoms.TEXT === id) return 'TEXT'
  return null
}

const text_target = (state, name) => {
  if (TEXT_MIMES.includes(name)) return state.atoms[name] ?? 0
  if (name === 'STRING' || name === 'TEXT') return state.atoms[name] ?? 0
  return 0
}

const cleanup_incoming = (state, property) => {
  const transfer = state.incoming.get(property)
  if (transfer !== undefined) state.incoming.delete(property)
  return transfer ?? null
}

const write_property = (state, { window, property, type, format, data }) =>
  send_packet(state, change_property_bytes({ window, property, type, format, data }))

const finish_incoming = (state, property, transfer) => {
  cleanup_incoming(state, property)
  const total = transfer.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  if (total > state.max_bytes) {
    emit(state, 'error', { selection: transfer.selection, errors: [`clipboard text exceeds ${state.max_bytes} bytes`] })
    return fail([`clipboard text exceeds ${state.max_bytes} bytes`], { selection: transfer.selection })
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of transfer.chunks) {
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  const text = decoder.decode(bytes)
  const result = {
    ok: true, kind: 'data', selection: transfer.selection, mime: transfer.mime, text, bytes: total, incremental: true,
  }
  emit(state, 'data', result)
  return result
}

const advance_outgoing = async (state, key) => {
  const transfer = state.outgoing.get(key)
  if (transfer === undefined) return null
  if (transfer.index < transfer.chunks.length) {
    const chunk = encoder.encode(transfer.chunks[transfer.index])
    transfer.index += 1
    const error = await write_property(state, {
      window: transfer.requestor,
      property: transfer.property,
      type: transfer.target,
      format: FORMAT_8,
      data: chunk,
    })
    if (error !== null) return fail([error.message])
    return { ok: true, kind: 'incr-chunk', index: transfer.index - 1, bytes: chunk.length }
  }
  state.outgoing.delete(key)
  const error = await write_property(state, {
    window: transfer.requestor,
    property: transfer.property,
    type: transfer.target,
    format: FORMAT_8,
    data: new Uint8Array(0),
  })
  if (error !== null) return fail([error.message])
  return { ok: true, kind: 'incr-end' }
}

const handle_selection_request = async (state, event) => {
  const selection = selection_name(state, event.selection)
  const local = selection === null ? undefined : state.local.get(selection)
  if (!state.enabled || local === undefined) {
    const refused = await notify_selection(state, {
      time: event.time, requestor: event.requestor, selection: event.selection,
      target: event.target, property: 0,
    })
    if (refused !== null) return fail([refused.message])
    return fail([`selection is not owned: ${selection ?? event.selection}`])
  }
  if (event.target === state.atoms.TARGETS) {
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
    const notified = await notify_selection(state, {
      time: event.time, requestor: event.requestor, selection: event.selection,
      target: event.target, property: event.property,
    })
    if (notified !== null) return fail([notified.message])
    return { ok: true, kind: 'targets', targets: TEXT_MIMES }
  }
  const requested = target_name(state, event.target)
  if (requested === null) {
    const notified = await notify_selection(state, {
      time: event.time, requestor: event.requestor, selection: event.selection,
      target: event.target, property: 0,
    })
    if (notified !== null) return fail([notified.message])
    return fail(['unsupported clipboard target'])
  }
  const payload = encoder.encode(local.text)
  if (payload.length <= state.chunk_bytes) {
    const error = await write_property(state, {
      window: event.requestor,
      property: event.property,
      type: event.target,
      format: FORMAT_8,
      data: payload,
    })
    if (error !== null) return fail([error.message])
    const notified = await notify_selection(state, {
      time: event.time, requestor: event.requestor, selection: event.selection,
      target: event.target, property: event.property,
    })
    if (notified !== null) return fail([notified.message])
    return { ok: true, kind: 'data', bytes: payload.length }
  }
  const marker = await write_property(state, {
    window: event.requestor,
    property: event.property,
    type: state.atoms.INCR,
    format: FORMAT_32,
    data: u32(state.chunk_bytes),
  })
  if (marker !== null) return fail([marker.message])
  const selected = await send_packet(state, select_input(event.requestor, EVENT_MASK.PROPERTY_CHANGE))
  if (selected !== null) return fail([selected.message])
  const notified = await notify_selection(state, {
    time: event.time, requestor: event.requestor, selection: event.selection,
    target: event.target, property: event.property,
  })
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

const read_property = async (state, property) => {
  const reply = await Promise.resolve().then(() => state.connection.roundtrip(get_property({
    window: state.window, property, type: 0, offset: 0, length: Math.ceil(state.max_bytes / 4),
  }))).catch(the_error)
  if (reply instanceof Error) return reply
  if (!(reply instanceof Uint8Array) || reply.length < 32 || reply[0] !== 1) {
    return new Error('clipboard GetProperty did not return a reply')
  }
  return reply
}

const handle_incoming_chunk = async (state, property) => {
  const transfer = state.incoming.get(property)
  if (transfer === undefined) return null
  const reply = await read_property(state, property)
  if (reply instanceof Error) {
    cleanup_incoming(state, property)
    return fail([reply.message])
  }
  const parsed = parse_property(reply)
  const deleted = await send_packet(state, delete_property(state.window, property))
  if (deleted !== null) {
    cleanup_incoming(state, property)
    return fail([deleted.message])
  }
  if (parsed.format !== FORMAT_8) {
    cleanup_incoming(state, property)
    return fail(['INCR clipboard chunk was not 8-bit text'])
  }
  const data = property_data(reply)
  if (data.length === 0) return finish_incoming(state, property, transfer)
  transfer.chunks.push(data)
  const total = transfer.chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  if (total > state.max_bytes) {
    cleanup_incoming(state, property)
    emit(state, 'error', { selection: transfer.selection, errors: [`clipboard text exceeds ${state.max_bytes} bytes`] })
    return fail([`clipboard text exceeds ${state.max_bytes} bytes`], { selection: transfer.selection })
  }
  return { ok: true, kind: 'incr-chunk', received: total }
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
    state.incoming.set(event.property, {
      selection: selection ?? 'CLIPBOARD', mime, chunks: [], started: Date.now(),
    })
    return { ok: true, kind: 'incr-start', selection: selection ?? 'CLIPBOARD', mime }
  }
  const deleted = await send_packet(state, delete_property(state.window, event.property))
  if (deleted !== null) return fail([deleted.message])
  if (parsed.format !== FORMAT_8) return fail(['clipboard data was not 8-bit text'])
  const data = property_data(reply)
  if (data.length > state.max_bytes) {
    emit(state, 'error', { selection, errors: [`clipboard text exceeds ${state.max_bytes} bytes`] })
    return fail([`clipboard text exceeds ${state.max_bytes} bytes`], { selection })
  }
  const text = decoder.decode(data)
  const result = { ok: true, kind: 'data', selection: selection ?? 'CLIPBOARD', mime, text, bytes: data.length, incremental: false }
  emit(state, 'data', result)
  return result
}

const handle_property_notify = async (state, event) => {
  const deleted = event.deleted === true || event.state === 1
  const key = `${event.window}:${event.atom}`
  if (event.window !== state.window) return deleted ? advance_outgoing(state, key) : null
  if (deleted) return null
  return handle_incoming_chunk(state, event.atom)
}

const handle_event = async (state, event) => {
  if (event === null || typeof event !== 'object') return null
  if (event.type === EVENT_SELECTION_REQUEST) return handle_selection_request(state, event)
  if (event.type === EVENT_SELECTION_NOTIFY) return handle_selection_notify(state, event)
  if (event.type === EVENT_PROPERTY_NOTIFY) return handle_property_notify(state, event)
  if (event.type === EVENT_SELECTION_CLEAR) {
    const selection = selection_name(state, event.selection)
    if (selection !== null) state.local.delete(selection)
    emit(state, 'clear', { selection })
    return { ok: true, kind: 'clear', selection }
  }
  return null
}

const ensure_atoms = (state) => {
  if (state.atoms !== null) return Promise.resolve(state.atoms)
  if (state.atoms_promise !== null) return state.atoms_promise
  state.atoms_promise = intern_names(state.connection, ATOM_NAMES).then((atoms) => {
    state.atoms = atoms
    return atoms
  }, (error) => {
    state.atoms_promise = null
    throw error
  })
  return state.atoms_promise
}

export const create_x_clipboard = (options = {}) => {
  const connection = options.connection ?? options.x ?? null
  const window = options.window ?? 0
  if (connection === null || connection === undefined || typeof connection.send !== 'function' ||
      typeof connection.roundtrip !== 'function') {
    return new Error('mesh x clipboard: an X connection with send() and roundtrip() is required')
  }
  if (!Number.isInteger(window) || window <= 0) {
    return new Error('mesh x clipboard: a selection window id is required')
  }
  const state = {
    connection,
    window,
    enabled: options.allow !== false,
    max_bytes: Number.isInteger(options.max_bytes) && options.max_bytes > 0 ? options.max_bytes : MAX_CLIPBOARD_BYTES,
    chunk_bytes: Number.isInteger(options.chunk_bytes) && options.chunk_bytes > 0 ? options.chunk_bytes : INCR_CHUNK_BYTES,
    atoms: null,
    atoms_promise: null,
    local: new Map(),
    outgoing: new Map(),
    incoming: new Map(),
    handlers: new Map(),
    selected: false,
  }

  const ready = async () => {
    const atoms = await ensure_atoms(state).catch(the_error)
    if (atoms instanceof Error) return atoms
    if (state.selected !== true) {
      const selected = await send_packet(state, select_input(window, EVENT_MASK.PROPERTY_CHANGE))
      if (selected !== null) return selected
      state.selected = true
    }
    return atoms
  }

  const init = async () => {
    const atoms = await ready()
    return atoms instanceof Error ? fail([atoms.message]) : { ok: true }
  }

  const publish = async (request = {}) => {
    if (!state.enabled) return fail(['clipboard relay is disabled'])
    const selection = request.selection ?? 'CLIPBOARD'
    const mime = request.mime ?? 'UTF8_STRING'
    if (!SELECTIONS.includes(selection)) return fail([`selection must be one of ${SELECTIONS.join(', ')}`])
    if (!TEXT_MIMES.includes(mime)) return fail([`mime must be one of ${TEXT_MIMES.join(', ')}`])
    if (typeof request.text !== 'string') return fail(['clipboard text must be a string'])
    const bytes = text_bytes(request.text)
    if (bytes > state.max_bytes) return fail([`clipboard text exceeds ${state.max_bytes} bytes`])
    const atoms = await ready()
    if (atoms instanceof Error) return fail([atoms.message])
    const error = await send_packet(state, set_selection_owner({
      window, selection: atoms[selection], time: 0,
    }))
    if (error !== null) return fail([error.message])
    state.local.set(selection, {
      mime, text: request.text, bytes, chunks: clipboard_chunks(request.text, state.chunk_bytes),
    })
    emit(state, 'local', { selection, mime, bytes })
    return { ok: true, selection, mime, bytes, chunked: bytes > state.chunk_bytes }
  }

  const request = async (request_options = {}) => {
    if (!state.enabled) return fail(['clipboard relay is disabled'])
    const selection = request_options.selection ?? 'CLIPBOARD'
    const target = request_options.target ?? 'UTF8_STRING'
    if (!SELECTIONS.includes(selection)) return fail([`selection must be one of ${SELECTIONS.join(', ')}`])
    const atoms = await ready()
    if (atoms instanceof Error) return fail([atoms.message])
    const target_atom = text_target(state, target)
    if (!(target_atom > 0)) return fail([`unsupported clipboard target ${target}`])
    const property = atoms[PROPERTY_NAME]
    const error = await send_packet(state, convert_selection({
      requestor: window, selection: atoms[selection], target: target_atom, property, time: 0,
    }))
    if (error !== null) return fail([error.message])
    return { ok: true, selection, target, property }
  }

  const owner = async (selection = 'CLIPBOARD') => {
    const atoms = await ready()
    if (atoms instanceof Error) return fail([atoms.message])
    if (!SELECTIONS.includes(selection)) return fail([`selection must be one of ${SELECTIONS.join(', ')}`])
    const reply = await Promise.resolve().then(() => state.connection.roundtrip(get_selection_owner(atoms[selection]))).catch(the_error)
    if (reply instanceof Error) return fail([reply.message])
    if (!(reply instanceof Uint8Array) || reply.length < 32 || reply[0] !== 1) {
      return fail(['GetSelectionOwner did not return a reply'])
    }
    return { ok: true, selection, owner: selection_owner(reply), self: selection_owner(reply) === window }
  }

  return {
    init,
    publish,
    request,
    owner,
    window: () => window,
    connection,
    close: async () => null,
    set_local_text: publish,
    handle_event: (event) => handle_event(state, event),
    on: (event, handler) => add_handler(state, event, handler),
    local: (selection = 'CLIPBOARD') => {
      const entry = state.local.get(selection)
      return entry === undefined ? null : { selection, mime: entry.mime, text: entry.text, bytes: entry.bytes }
    },
    pending: () => ({ outgoing: state.outgoing.size, incoming: state.incoming.size }),
    set_enabled: (enabled) => {
      state.enabled = enabled === true
      return { ok: true, enabled: state.enabled }
    },
    atoms: () => state.atoms,
  }
}
