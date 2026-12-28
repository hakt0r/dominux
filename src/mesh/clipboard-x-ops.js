import { attempt } from '../async.js'
import { emit } from './handlers.js'
import { fail } from './result.js'
import {
  convert_selection,
  EVENT_MASK,
  get_selection_owner,
  select_input,
  selection_owner,
  set_selection_owner,
} from 'rt:x11/wire.js'
import { SELECTIONS, TEXT_MIMES } from './protocol.js'
import { clipboard_chunks, text_bytes } from './clipboard.js'
import { atoms_of as ensure_atoms } from './atoms.js'
import { ATOM_NAMES, PROPERTY_NAME, send_packet, text_target } from './clipboard-x-wire.js'
const selection_error = (selection) =>
  SELECTIONS.includes(selection) ? null : fail([`selection must be one of ${SELECTIONS.join(', ')}`])
const mime_error = (mime) => TEXT_MIMES.includes(mime) ? null : fail([`mime must be one of ${TEXT_MIMES.join(', ')}`])
const ready_atoms = async (state) => {
  const selected = state.selected === true
    ? null
    : await send_packet(state, select_input(state.window, EVENT_MASK.PROPERTY_CHANGE))
  if (selected !== null && selected !== undefined) return selected
  state.selected = true
  return await attempt(() => ensure_atoms(state, ATOM_NAMES))
}
export const ready = async (state) => {
  if (state.atoms !== null && state.selected === true) return state.atoms
  const atoms = await attempt(() => ensure_atoms(state, ATOM_NAMES))
  if (atoms instanceof Error) return atoms
  return ready_atoms(state)
}
export const init_clipboard = async (state) => {
  const atoms = await ready(state)
  return atoms instanceof Error ? fail([atoms.message]) : { ok: true }
}
export const publish_text = async (state, request = {}) => {
  if (!state.enabled) return fail(['clipboard relay is disabled'])
  const selection = request.selection ?? 'CLIPBOARD'
  const mime = request.mime ?? 'UTF8_STRING'
  const invalid = selection_error(selection) ?? mime_error(mime)
  if (invalid !== null) return invalid
  if (typeof request.text !== 'string') return fail(['clipboard text must be a string'])
  const bytes = text_bytes(request.text)
  if (bytes > state.max_bytes) return fail([`clipboard text exceeds ${state.max_bytes} bytes`])
  const atoms = await ready(state)
  if (atoms instanceof Error) return fail([atoms.message])
  const error = await send_packet(
    state,
    set_selection_owner({ window: state.window, selection: atoms[selection], time: 0 }),
  )
  if (error !== null) return fail([error.message])
  state.local.set(selection, {
    mime,
    text: request.text,
    bytes,
    chunks: clipboard_chunks(request.text, state.chunk_bytes),
  })
  emit(state, 'local', { selection, mime, bytes })
  return { ok: true, selection, mime, bytes, chunked: bytes > state.chunk_bytes }
}
export const request_text = async (state, options = {}) => {
  if (!state.enabled) return fail(['clipboard relay is disabled'])
  const selection = options.selection ?? 'CLIPBOARD'
  const target = options.target ?? 'UTF8_STRING'
  const invalid = selection_error(selection)
  if (invalid !== null) return invalid
  const atoms = await ready(state)
  if (atoms instanceof Error) return fail([atoms.message])
  const target_atom = text_target(state, target)
  if (!(target_atom > 0)) return fail([`unsupported clipboard target ${target}`])
  const property = atoms[PROPERTY_NAME]
  const error = await send_packet(
    state,
    convert_selection({
      requestor: state.window,
      selection: atoms[selection],
      target: target_atom,
      property,
      time: 0,
    }),
  )
  if (error !== null) return fail([error.message])
  return { ok: true, selection, target, property }
}
export const owner_of = async (state, selection = 'CLIPBOARD') => {
  const atoms = await ready(state)
  if (atoms instanceof Error) return fail([atoms.message])
  const invalid = selection_error(selection)
  if (invalid !== null) return invalid
  const reply = await attempt(() => state.connection.roundtrip(get_selection_owner(atoms[selection])))
  if (reply instanceof Error) return fail([reply.message])
  if (!(reply instanceof Uint8Array) || reply.length < 32 || reply[0] !== 1) {
    return fail(['GetSelectionOwner did not return a reply'])
  }
  return { ok: true, selection, owner: selection_owner(reply), self: selection_owner(reply) === state.window }
}
