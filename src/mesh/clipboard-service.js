// clipboard-service — text-only selection adapter over the pure clipboard
// module. X selection ownership and INCR transfer arrive in C3; this layer
// keeps the opt-in, mime and size rules intact for session routing.

import {
  allow_peer as set_peer_opt_in,
  create_clipboard,
  offer_for,
  peer_allowed,
  receive_text,
  relay_chunks,
  set_local_text,
} from './clipboard.js'

const fail = (errors) => ({ ok: false, errors: Array.isArray(errors) ? errors : [errors] })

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

const text_entry = (state, selection) => state.state.entries.get(selection) ?? null

const on_offer = (state, request = {}) => {
  if (!peer_allowed(state.state, request.peer)) return fail(`clipboard is not allowed for peer ${request.peer}`)
  state.offers.set(request.selection, new Set(request.mimes ?? []))
  emit(state, 'offer', { ...request })
  return { ok: true, selection: request.selection, mimes: [...(request.mimes ?? [])] }
}

const on_request = (state, request = {}) => {
  if (!peer_allowed(state.state, request.peer)) return fail(`clipboard is not allowed for peer ${request.peer}`)
  const relay = relay_chunks(state.state, { selection: request.selection, peer: request.peer })
  if (!relay.ok) return relay
  const entry = text_entry(state, request.selection)
  if (entry === null) return fail(`no clipboard entry for ${request.selection}`)
  if (typeof request.mime === 'string' && request.mime !== entry.mime) {
    return fail(`clipboard mime mismatch: offered ${entry.mime}, requested ${request.mime}`)
  }
  emit(state, 'request', { ...request })
  return { ok: true, selection: request.selection, mime: entry.mime, data: entry.text, chunks: relay.chunks }
}

const on_data = (state, request = {}) => {
  if (!peer_allowed(state.state, request.peer)) return fail(`clipboard is not allowed for peer ${request.peer}`)
  const stored = receive_text(state.state, { selection: request.selection, mime: request.mime, text: request.data })
  if (!stored.ok) return stored
  state.offers.delete(request.selection)
  emit(state, 'data', { ...request })
  return { ok: true, selection: request.selection, mime: request.mime, bytes: stored.entry.bytes }
}

export const create_clipboard_service = (options = {}) => {
  const state = {
    state: create_clipboard(options),
    offers: new Map(),
    handlers: new Map(),
  }

  return {
    allow_peer(peer, allowed = true) {
      return set_peer_opt_in(state.state, peer, allowed)
    },
    peer_allowed(peer) {
      return peer_allowed(state.state, peer)
    },
    set_local_text(request = {}) {
      const stored = set_local_text(state.state, request)
      if (!stored.ok) return stored
      emit(state, 'local', { ...request, source: 'local' })
      return { ok: true, selection: stored.entry.selection, mime: stored.entry.mime, bytes: stored.entry.bytes }
    },
    offer(selection = 'CLIPBOARD') {
      return offer_for(state.state, selection)
    },
    text(selection = 'CLIPBOARD') {
      return text_entry(state, selection)?.text ?? null
    },
    on_offer: (request) => on_offer(state, request),
    on_request: (request) => on_request(state, request),
    on_data: (request) => on_data(state, request),
    offers: () => Object.fromEntries([...state.offers.entries()].map(([selection, mimes]) => [selection, [...mimes]])),
    on(event, handler) {
      return add_handler(state, event, handler)
    },
  }
}
