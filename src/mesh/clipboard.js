import { SELECTIONS, TEXT_MIMES } from './protocol.js'

export const MAX_CLIPBOARD_BYTES = 1024 * 1024
export const INCR_CHUNK_BYTES = 64 * 1024

const encoder = new TextEncoder()
const fail = (errors) => ({ ok: false, errors })

export const text_bytes = (text) => encoder.encode(String(text ?? '')).length

export const clipboard_chunks = (text, chunk_bytes = INCR_CHUNK_BYTES) => {
  if (typeof text !== 'string' || text === '') return []
  if (!Number.isInteger(chunk_bytes) || chunk_bytes <= 0) return []
  const chunks = []
  let current = ''
  let size = 0
  for (const char of text) {
    const bytes = encoder.encode(char).length
    if (size + bytes > chunk_bytes && current !== '') {
      chunks.push(current)
      current = ''
      size = 0
    }
    current += char
    size += bytes
  }
  if (current !== '') chunks.push(current)
  return chunks
}

export const create_clipboard = (options = {}) => ({
  allow: options.allow !== false,
  maxBytes: Number.isInteger(options.max_bytes) && options.max_bytes > 0 ? options.max_bytes : MAX_CLIPBOARD_BYTES,
  chunkBytes: Number.isInteger(options.chunk_bytes) && options.chunk_bytes > 0 ? options.chunk_bytes : INCR_CHUNK_BYTES,
  entries: new Map(),
  peerOptIn: new Map(),
})

export const allow_peer = (state, peer, allowed = true) => {
  if (typeof peer !== 'string' || peer === '') return fail(['peer id must be a non-empty string'])
  state.peerOptIn.set(peer, allowed === true)
  return { ok: true, peer, allowed: allowed === true }
}

export const peer_allowed = (state, peer) => state.peerOptIn.get(peer) === true

const validate_text = (state, text) => {
  const errors = []
  if (typeof text !== 'string') errors.push('clipboard text must be a string')
  else if (text_bytes(text) > state.maxBytes) errors.push(`clipboard text exceeds ${state.maxBytes} bytes`)
  return errors
}

const validate_selection_mime = (selection, mime) => {
  const errors = []
  if (!SELECTIONS.includes(selection)) errors.push(`selection must be one of ${SELECTIONS.join(', ')}`)
  if (!TEXT_MIMES.includes(mime)) errors.push(`mime must be one of ${TEXT_MIMES.join(', ')}`)
  return errors
}

const store_text = (state, { selection, mime, text, source }) => {
  if (!state.allow) return fail(['clipboard relay is disabled'])
  const errors = [...validate_selection_mime(selection, mime), ...validate_text(state, text)]
  if (errors.length > 0) return fail(errors)
  const entry = { selection, mime, text, bytes: text_bytes(text), chunks: clipboard_chunks(text, state.chunkBytes), source }
  state.entries.set(selection, entry)
  return { ok: true, entry }
}

export const set_local_text = (state, { selection = 'CLIPBOARD', mime = 'UTF8_STRING', text = '' } = {}) =>
  store_text(state, { selection, mime, text, source: 'local' })

export const receive_text = (state, { selection = 'CLIPBOARD', mime = 'UTF8_STRING', text = '' } = {}) =>
  store_text(state, { selection, mime, text, source: 'remote' })

export const offer_for = (state, selection = 'CLIPBOARD') => {
  const entry = state.entries.get(selection)
  if (entry === undefined) return fail([`no clipboard entry for ${selection}`])
  return { ok: true, selection, mimes: [entry.mime] }
}

export const relay_chunks = (state, { selection = 'CLIPBOARD', peer } = {}) => {
  if (!state.allow) return fail(['clipboard relay is disabled'])
  if (!peer_allowed(state, peer)) return fail([`clipboard is not allowed for peer ${peer}`])
  const entry = state.entries.get(selection)
  if (entry === undefined) return fail([`no clipboard entry for ${selection}`])
  return {
    ok: true,
    selection,
    mime: entry.mime,
    bytes: entry.bytes,
    chunks: [...entry.chunks],
  }
}
