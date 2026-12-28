// x-windows — X11 top-level window enumeration and WindowMeta extraction.
// Works against any connection with `roundtrip` (the real rt:x11 client or a
// fake in tests).

import {
  get_geometry,
  get_property,
  get_window_attributes,
  intern_atom,
  parse_geometry,
  parse_property,
  parse_query_tree,
  parse_window_attributes,
  property_data,
  property_text,
  property_u32_values,
  query_tree,
  u32_at,
} from 'rt:x11/wire.js'
import { validate_window_meta } from './protocol.js'
import { make_window_id, normalize_display, parse_window_id } from './window-id.js'

export const DIRECT_SCANOUT_PROPERTY = '_NET_WM_BYPASS_COMPOSITOR'

export const WINDOW_ATOM_NAMES = Object.freeze([
  '_NET_CLIENT_LIST',
  '_NET_WM_NAME',
  'WM_NAME',
  'WM_CLASS',
  'WM_TRANSIENT_FOR',
  '_NET_WM_WINDOW_TYPE',
  '_NET_WM_WINDOW_TYPE_NORMAL',
  '_NET_WM_WINDOW_TYPE_DIALOG',
  '_NET_WM_WINDOW_TYPE_UTILITY',
  '_NET_WM_WINDOW_TYPE_SPLASH',
  '_NET_WM_WINDOW_TYPE_DOCK',
  '_NET_WM_WINDOW_TYPE_DESKTOP',
  '_NET_WM_WINDOW_TYPE_MENU',
  '_NET_WM_WINDOW_TYPE_POPUP_MENU',
  '_NET_WM_WINDOW_TYPE_DROPDOWN_MENU',
  '_NET_WM_WINDOW_TYPE_TOOLTIP',
  '_NET_WM_WINDOW_TYPE_NOTIFICATION',
  'WM_NORMAL_HINTS',
  'ATOM',
  'CARDINAL',
  DIRECT_SCANOUT_PROPERTY,
])

const TYPE_NAMES = Object.freeze({
  _NET_WM_WINDOW_TYPE_NORMAL: 'normal',
  _NET_WM_WINDOW_TYPE_DIALOG: 'dialog',
  _NET_WM_WINDOW_TYPE_UTILITY: 'utility',
  _NET_WM_WINDOW_TYPE_SPLASH: 'splash',
  _NET_WM_WINDOW_TYPE_DOCK: 'dock',
  _NET_WM_WINDOW_TYPE_DESKTOP: 'desktop',
  _NET_WM_WINDOW_TYPE_MENU: 'menu',
  _NET_WM_WINDOW_TYPE_POPUP_MENU: 'menu',
  _NET_WM_WINDOW_TYPE_DROPDOWN_MENU: 'menu',
  _NET_WM_WINDOW_TYPE_TOOLTIP: 'tooltip',
  _NET_WM_WINDOW_TYPE_NOTIFICATION: 'notification',
})

const PROPERTY_LENGTH = 0x10000
const PMIN_SIZE = 1 << 4
const PMAX_SIZE = 1 << 5
const the_error = (error) => error

export const intern_names = async (connection, names) => {
  if (typeof connection.intern_atoms === 'function') {
    const atoms = await Promise.resolve().then(() => connection.intern_atoms(names))
    if (atoms instanceof Error) throw atoms
    if (atoms !== null && typeof atoms === 'object') return { ...atoms }
  }
  const atoms = {}
  for (const name of names) {
    const reply = await connection.roundtrip(intern_atom(name))
    if (reply instanceof Error) throw reply
    atoms[name] = u32_at(reply, 8)
  }
  return atoms
}

const read_reply = async (connection, packet) => {
  try {
    return await Promise.resolve(connection.roundtrip(packet))
  } catch (error) {
    return the_error(error)
  }
}

const read_property_reply = async (connection, xid, property, options = {}) => {
  if (!property) return null
  const reply = await read_reply(connection, get_property({
    window: xid,
    property,
    type: options.type ?? 0,
    offset: 0,
    length: options.length ?? PROPERTY_LENGTH,
  }))
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return null
  return parse_property(reply)
}

const read_text_property = async (connection, xid, property) => {
  if (!property) return ''
  const reply = await read_reply(connection, get_property({
    window: xid, property, type: 0, offset: 0, length: PROPERTY_LENGTH,
  }))
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return ''
  const parsed = parse_property(reply)
  if (parsed.count === 0 || parsed.type === 0) return ''
  return property_text(reply)
}

const read_window_class = async (connection, xid, atom) => {
  if (!atom) return ['', '']
  const reply = await read_reply(connection, get_property({
    window: xid, property: atom, type: 0, offset: 0, length: PROPERTY_LENGTH,
  }))
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return ['', '']
  const parsed = parse_property(reply)
  if (parsed.type === 0 || parsed.count === 0) return ['', '']
  const text = new TextDecoder().decode(property_data(reply))
  const parts = text.split('\u0000')
  return [parts[0] ?? '', parts[1] ?? '']
}

const read_size_hints = async (connection, xid, atom) => {
  const empty = { min_w: 0, min_h: 0, max_w: 0, max_h: 0 }
  if (!atom) return empty
  const reply = await read_reply(connection, get_property({
    window: xid, property: atom, type: 0, offset: 0, length: PROPERTY_LENGTH,
  }))
  if (!(reply instanceof Uint8Array) || reply[0] !== 1) return empty
  const parsed = parse_property(reply)
  if (parsed.type === 0 || parsed.format !== 32) return empty
  const flags = u32_at(property_data(reply), 0)
  const values = property_u32_values(reply)
  return {
    min_w: (flags & PMIN_SIZE) !== 0 ? (values[5] ?? 0) : 0,
    min_h: (flags & PMIN_SIZE) !== 0 ? (values[6] ?? 0) : 0,
    max_w: (flags & PMAX_SIZE) !== 0 ? (values[7] ?? 0) : 0,
    max_h: (flags & PMAX_SIZE) !== 0 ? (values[8] ?? 0) : 0,
  }
}

export const create_window_reader = (options = {}) => {
  const connection = options.connection
  const host = options.host ?? 'desktop'
  const display = options.display ?? ':1'
  const include_override = options.include_override_redirect !== false
  const state = {
    atoms: null,
    initializing: null,
    cache: new Map(),
  }

  const atom = (name) => (state.atoms === null ? 0 : state.atoms[name] ?? 0)
  const window_of = (xid) => make_window_id(host, display, `0x${(xid >>> 0).toString(16)}`)

  const init = () => {
    if (state.initializing !== null) return state.initializing
    state.initializing = intern_names(connection, WINDOW_ATOM_NAMES).then((atoms) => {
      state.atoms = atoms
      return atoms
    }, (error) => {
      state.initializing = null
      throw error
    })
    return state.initializing
  }

  const atom_name = (id) => {
    if (state.atoms === null) return null
    for (const [name, value] of Object.entries(state.atoms)) if (value === id) return name
    return null
  }

  const wm_type_of = async (xid, override_redirect) => {
    const property = atom('_NET_WM_WINDOW_TYPE')
    if (!property) return override_redirect ? 'popup' : 'normal'
    const reply = await read_reply(connection, get_property({
      window: xid, property, type: 0, offset: 0, length: 16,
    }))
    if (!(reply instanceof Uint8Array) || reply[0] !== 1) return override_redirect ? 'popup' : 'normal'
    const parsed = parse_property(reply)
    if (parsed.type === 0 || parsed.format !== 32) return override_redirect ? 'popup' : 'normal'
    const values = property_u32_values(reply)
    const name = values.length > 0 ? atom_name(values[0]) : null
    if (name !== null && TYPE_NAMES[name] !== undefined) return TYPE_NAMES[name]
    return override_redirect ? 'popup' : 'normal'
  }

  const read = async (xid, { require_mapped = true } = {}) => {
    await init()
    const attrs_reply = await read_reply(connection, get_window_attributes(xid))
    if (!(attrs_reply instanceof Uint8Array) || attrs_reply[0] !== 1) return null
    const attrs = parse_window_attributes(attrs_reply)
    if (require_mapped && attrs.map_state !== 2) return null
    const geometry_reply = await read_reply(connection, get_geometry(xid))
    if (!(geometry_reply instanceof Uint8Array) || geometry_reply[0] !== 1) return null
    const geometry = parse_geometry(geometry_reply)
    const title = (await read_text_property(connection, xid, atom('_NET_WM_NAME'))) ||
      (await read_text_property(connection, xid, atom('WM_NAME')))
    const window_class = await read_window_class(connection, xid, atom('WM_CLASS'))
    let transient = null
    const transient_reply = await read_property_reply(connection, xid, atom('WM_TRANSIENT_FOR'), { length: 4 })
    if (transient_reply !== null && transient_reply.type !== 0 && transient_reply.format === 32) {
      const parent_xid = transient_reply.values[0] ?? 0
      if (parent_xid !== 0) transient = window_of(parent_xid)
    }
    const wm_type = await wm_type_of(xid, attrs.override_redirect)
    const size_hints = await read_size_hints(connection, xid, atom('WM_NORMAL_HINTS'))
    const raw = {
      window: window_of(xid),
      title,
      class: window_class,
      geometry: {
        x: geometry.x,
        y: geometry.y,
        width: geometry.width,
        height: geometry.height,
        border: geometry.border,
      },
      override_redirect: attrs.override_redirect,
      transient_for: transient,
      wm_type,
      size_hints,
      parent: transient,
    }
    const checked = validate_window_meta(raw)
    if (!checked.ok) return null
    state.cache.set(checked.window.window, checked.window)
    return checked.window
  }

  const list = async () => {
    await init()
    const root = connection.root ?? connection.screen?.root ?? 0
    if (root === 0) return []
    const candidates = []
    const seen = new Set()
    const add = (xid) => {
      if (!Number.isInteger(xid) || xid === 0 || seen.has(xid)) return
      seen.add(xid)
      candidates.push(xid)
    }
    const client_list = await read_property_reply(connection, root, atom('_NET_CLIENT_LIST'))
    if (client_list !== null && client_list.type !== 0 && client_list.format === 32) {
      for (const xid of client_list.values) add(xid)
    }
    const tree_reply = await read_reply(connection, query_tree(root))
    if (tree_reply instanceof Uint8Array && tree_reply[0] === 1) {
      for (const xid of parse_query_tree(tree_reply).children) add(xid)
    }
    const windows = []
    const live = new Set()
    for (const xid of candidates) {
      const meta = await read(xid)
      if (meta === null) continue
      if (!include_override && meta.override_redirect) continue
      windows.push(meta)
      live.add(meta.window)
    }
    for (const key of [...state.cache.keys()]) if (!live.has(key)) state.cache.delete(key)
    return windows
  }

  const meta = async (window) => {
    const parsed = parse_window_id(window)
    if (parsed === null) return null
    if (parsed.host !== host || parsed.display !== normalize_display(display)) return null
    const found = await read(parsed.xid)
    if (found === null) state.cache.delete(window)
    return found
  }

  const xid_of = (window) => {
    const parsed = parse_window_id(window)
    if (parsed === null) return null
    if (parsed.host !== host || parsed.display !== normalize_display(display)) return null
    return parsed.xid
  }

  return {
    init,
    list,
    meta,
    read,
    xid_of,
    atom,
    atoms: () => state.atoms,
    cache: () => state.cache,
    window_of,
  }
}

export { parse_window_id, normalize_display, make_window_id }
