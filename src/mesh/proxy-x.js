import { DEFAULT_DEPTH, DEFAULT_ID_START, PROXY_ATOM_NAMES, PROXY_EVENT_MASK } from './proxy-x-properties.js'
import { close_proxy, destroy_proxy, open_proxy, present_proxy, remote_window_of, update_proxy } from './proxy-x-ops.js'
export { PROXY_ATOM_NAMES, PROXY_EVENT_MASK }
const proxy_state = (connection, options) => ({
  connection,
  depth: options.depth ?? connection.depth ?? DEFAULT_DEPTH,
  transport: options.transport ?? 'auto',
  next_id: options.id_start ?? DEFAULT_ID_START,
  atoms: null,
  atoms_promise: null,
  proxies: new Map(),
  closed: false,
})
export const create_x_proxy_backend = (options = {}) => {
  const connection = options.connection ?? options.x ?? null
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh x proxy: an X connection with send() is required')
  }
  const state = proxy_state(connection, options)
  return {
    open: (request = {}) => open_proxy(state, request),
    update: (request = {}) => update_proxy(state, request),
    present: (request = {}) => present_proxy(state, request),
    close: (request = {}) => close_proxy(state, request),
    destroy: () => destroy_proxy(state),
    connection,
    transport: state.transport,
    local_xid: (window) => state.proxies.get(window)?.xid ?? null,
    remote_window: (xid) => remote_window_of(state, xid),
    proxies: () =>
      [...state.proxies.values()].map((record) => ({
        window: record.window,
        xid: record.xid,
        parent: record.parent?.xid ?? null,
      })),
  }
}
