import { add_handler } from './handlers.js'
import { INCR_CHUNK_BYTES, MAX_CLIPBOARD_BYTES } from './clipboard.js'
import { handle_event } from './clipboard-x-events.js'
import { init_clipboard, owner_of, publish_text, request_text } from './clipboard-x-ops.js'
const clipboard_state = (connection, window, options) => ({
  connection,
  window,
  enabled: options.allow !== false,
  max_bytes: Number.isInteger(options.max_bytes) && options.max_bytes > 0 ? options.max_bytes : MAX_CLIPBOARD_BYTES,
  chunk_bytes: Number.isInteger(options.chunk_bytes) && options.chunk_bytes > 0
    ? options.chunk_bytes
    : INCR_CHUNK_BYTES,
  atoms: null,
  atoms_promise: null,
  local: new Map(),
  outgoing: new Map(),
  incoming: new Map(),
  handlers: new Map(),
  selected: false,
})
const valid_connection = (connection) =>
  connection !== null && connection !== undefined && typeof connection.send === 'function' &&
  typeof connection.roundtrip === 'function'
export const create_x_clipboard = (options = {}) => {
  const connection = options.connection ?? options.x ?? null
  const window = options.window ?? 0
  if (!valid_connection(connection)) {
    return new Error('mesh x clipboard: an X connection with send() and roundtrip() is required')
  }
  if (!Number.isInteger(window) || window <= 0) {
    return new Error('mesh x clipboard: a selection window id is required')
  }
  const state = clipboard_state(connection, window, options)
  return {
    init: () => init_clipboard(state),
    publish: (request = {}) => publish_text(state, request),
    request: (request_options = {}) => request_text(state, request_options),
    owner: (selection = 'CLIPBOARD') => owner_of(state, selection),
    window: () => window,
    connection,
    close: () => null,
    set_local_text: (request = {}) => publish_text(state, request),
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
