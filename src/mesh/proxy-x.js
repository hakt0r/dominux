// proxy-x — real X11 proxy windows for mesh. Each remote window maps to a
// local X window painted through the shared x11p PutImage presenter, with
// override-redirect popups parented to their proxy parent.

import {
  EVENT_MASK,
  change_property_bytes,
  change_property_string,
  change_property_u32,
  configure_window,
  create_window,
  destroy_window,
  map_window,
} from 'rt:x11/wire.js'
import { create_frame_presenter } from './present.js'
import { intern_names } from './x-windows.js'

const the_error = (error) => error
const DEFAULT_DEPTH = 24
const DEFAULT_ID_START = 0x100000
const DEFAULT_ID_BASE = 0x400000
const DEFAULT_ID_MASK = 0x1fffff
const STRING_BYTES = 8
const SIZE_HINTS_ITEMS = 18

const PROXY_ATOM_NAMES = Object.freeze([
  '_NET_WM_NAME',
  'WM_NAME',
  'UTF8_STRING',
  'STRING',
  'ATOM',
  'WINDOW',
  'CARDINAL',
  'WM_CLASS',
  'WM_TRANSIENT_FOR',
  'WM_NORMAL_HINTS',
  'WM_SIZE_HINTS',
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
])

const TYPE_ATOMS = Object.freeze({
  normal: '_NET_WM_WINDOW_TYPE_NORMAL',
  dialog: '_NET_WM_WINDOW_TYPE_DIALOG',
  utility: '_NET_WM_WINDOW_TYPE_UTILITY',
  splash: '_NET_WM_WINDOW_TYPE_SPLASH',
  dock: '_NET_WM_WINDOW_TYPE_DOCK',
  desktop: '_NET_WM_WINDOW_TYPE_DESKTOP',
  menu: '_NET_WM_WINDOW_TYPE_MENU',
  popup: '_NET_WM_WINDOW_TYPE_POPUP_MENU',
  tooltip: '_NET_WM_WINDOW_TYPE_TOOLTIP',
  notification: '_NET_WM_WINDOW_TYPE_NOTIFICATION',
})

const PROXY_EVENT_MASK = EVENT_MASK.KEY_PRESS | EVENT_MASK.KEY_RELEASE |
  EVENT_MASK.BUTTON_PRESS | EVENT_MASK.BUTTON_RELEASE |
  EVENT_MASK.POINTER_MOTION | EVENT_MASK.BUTTON_MOTION |
  EVENT_MASK.ENTER_WINDOW | EVENT_MASK.LEAVE_WINDOW |
  EVENT_MASK.FOCUS_CHANGE | EVENT_MASK.STRUCTURE_NOTIFY |
  EVENT_MASK.EXPOSE | EVENT_MASK.PROPERTY_CHANGE

const PMIN_SIZE = 1 << 4
const PMAX_SIZE = 1 << 5

const send_packet = async (connection, packet) => {
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh x proxy: the X connection cannot send requests')
  }
  const result = await Promise.resolve().then(() => connection.send(packet)).catch(the_error)
  return result instanceof Error ? result : null
}

const geometry_of = (meta) => {
  const geometry = meta?.geometry
  if (geometry === null || geometry === undefined) return new Error('proxy window metadata has no geometry')
  if (!Number.isInteger(geometry.width) || geometry.width <= 0 ||
      !Number.isInteger(geometry.height) || geometry.height <= 0) {
    return new Error('proxy window geometry must have positive integer dimensions')
  }
  return {
    x: Number.isInteger(geometry.x) ? geometry.x : 0,
    y: Number.isInteger(geometry.y) ? geometry.y : 0,
    width: geometry.width,
    height: geometry.height,
  }
}

const property_signature = (meta) => JSON.stringify({
  title: meta?.title ?? '',
  class: meta?.class ?? ['', ''],
  transient_for: meta?.transient_for ?? null,
  wm_type: meta?.wm_type ?? 'normal',
  size_hints: meta?.size_hints ?? null,
  override_redirect: meta?.override_redirect === true,
})

const class_bytes = (meta) => {
  const parts = Array.isArray(meta?.class) ? meta.class : ['', '']
  if (parts.every((part) => typeof part !== 'string' || part === '')) return null
  const instance = typeof parts[0] === 'string' ? parts[0] : ''
  const klass = typeof parts[1] === 'string' ? parts[1] : ''
  return new TextEncoder().encode(`${instance}\0${klass}\0`)
}

const size_hint_values = (meta) => {
  const hints = meta?.size_hints ?? {}
  const min_w = Number.isInteger(hints.min_w) ? hints.min_w : 0
  const min_h = Number.isInteger(hints.min_h) ? hints.min_h : 0
  const max_w = Number.isInteger(hints.max_w) ? hints.max_w : 0
  const max_h = Number.isInteger(hints.max_h) ? hints.max_h : 0
  if (min_w === 0 && min_h === 0 && max_w === 0 && max_h === 0) return null
  const values = new Array(SIZE_HINTS_ITEMS).fill(0)
  values[0] = (min_w > 0 || min_h > 0 ? PMIN_SIZE : 0) | (max_w > 0 || max_h > 0 ? PMAX_SIZE : 0)
  values[5] = min_w
  values[6] = min_h
  values[7] = max_w
  values[8] = max_h
  return values
}

const allocate_id = (state) => {
  const base = state.connection.id_base ?? DEFAULT_ID_BASE
  const mask = state.connection.id_mask ?? DEFAULT_ID_MASK
  const id = ((base & ~mask) | (state.next_id & mask)) >>> 0
  state.next_id = (state.next_id + 1) & mask
  if (state.next_id === 0) state.next_id = 1
  return id
}

const atoms_of = (state) => {
  if (state.atoms !== null) return Promise.resolve(state.atoms)
  if (state.atoms_promise !== null) return state.atoms_promise
  state.atoms_promise = intern_names(state.connection, PROXY_ATOM_NAMES).then((atoms) => {
    state.atoms = atoms
    return atoms
  }, (error) => {
    state.atoms_promise = null
    throw error
  })
  return state.atoms_promise
}

const parent_of = (state, meta) => {
  const reference = typeof meta?.parent === 'string' ? meta.parent : null
  if (reference === null) return null
  const record = state.proxies.get(reference)
  return record === undefined || record === null ? null : record
}

const placement_of = (state, meta, geometry) => {
  const root = state.connection.root ?? state.connection.screen?.root ?? 0
  const parent = parent_of(state, meta)
  if (meta?.override_redirect === true && parent !== null) {
    const parent_geometry = parent.meta?.geometry ?? { x: 0, y: 0 }
    return {
      parent: parent.xid,
      x: geometry.x - (parent_geometry.x ?? 0),
      y: geometry.y - (parent_geometry.y ?? 0),
    }
  }
  return { parent: root, x: geometry.x, y: geometry.y }
}

const apply_properties = async (state, record, atoms) => {
  const meta = record.meta
  const xid = record.xid
  const title = typeof meta.title === 'string' ? meta.title : ''
  if (title !== '') {
    const sent_name = await send_packet(state.connection,
      change_property_string(xid, atoms._NET_WM_NAME, atoms.UTF8_STRING, title))
    if (sent_name !== null) return sent_name
    const sent_wm_name = await send_packet(state.connection,
      change_property_string(xid, atoms.WM_NAME, atoms.STRING, title))
    if (sent_wm_name !== null) return sent_wm_name
  }
  const klass = class_bytes(meta)
  if (klass !== null) {
    const sent_class = await send_packet(state.connection,
      change_property_bytes({
        window: xid,
        property: atoms.WM_CLASS,
        type: atoms.STRING,
        format: STRING_BYTES,
        data: klass,
      }))
    if (sent_class !== null) return sent_class
  }
  const type_name = TYPE_ATOMS[meta.wm_type] ?? (meta.override_redirect === true ? TYPE_ATOMS.popup : TYPE_ATOMS.normal)
  const type_atom = atoms[type_name] ?? 0
  if (type_atom !== 0) {
    const sent_type = await send_packet(state.connection,
      change_property_u32(xid, atoms._NET_WM_WINDOW_TYPE, atoms.ATOM, [type_atom]))
    if (sent_type !== null) return sent_type
  }
  const transient_ref = typeof meta.transient_for === 'string' ? meta.transient_for : null
  const transient = transient_ref === null ? null : state.proxies.get(transient_ref) ?? null
  if (transient !== null && transient.xid !== xid) {
    const sent_transient = await send_packet(state.connection,
      change_property_u32(xid, atoms.WM_TRANSIENT_FOR, atoms.WINDOW, [transient.xid]))
    if (sent_transient !== null) return sent_transient
  }
  const hints = size_hint_values(meta)
  if (hints !== null) {
    const sent_hints = await send_packet(state.connection,
      change_property_u32(xid, atoms.WM_NORMAL_HINTS, atoms.WM_SIZE_HINTS, hints))
    if (sent_hints !== null) return sent_hints
  }
  return null
}

const destroy_local = async (state, record) => {
  const presenter = record.presenter
  record.presenter = null
  if (presenter !== null && typeof presenter.close === 'function') {
    await Promise.resolve().then(() => presenter.close()).catch(the_error)
  }
  await send_packet(state.connection, destroy_window(record.xid))
}

export const create_x_proxy_backend = (options = {}) => {
  const connection = options.connection ?? options.x ?? null
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh x proxy: an X connection with send() is required')
  }
  const state = {
    connection,
    depth: options.depth ?? connection.depth ?? DEFAULT_DEPTH,
    transport: options.transport ?? 'auto',
    next_id: options.id_start ?? DEFAULT_ID_START,
    atoms: null,
    atoms_promise: null,
    proxies: new Map(),
    closed: false,
  }

  const open = async (request = {}) => {
    if (state.closed) return new Error('mesh x proxy is closed')
    const meta = request.meta
    if (meta === null || meta === undefined || typeof meta !== 'object' || typeof meta.window !== 'string') {
      return new Error('proxy open needs window metadata')
    }
    if (state.proxies.has(meta.window)) return new Error(`proxy window already open: ${meta.window}`)
    const geometry = geometry_of(meta)
    if (geometry instanceof Error) return geometry
    const atoms = await atoms_of(state).catch(the_error)
    if (atoms instanceof Error) return atoms
    const xid = allocate_id(state)
    const gc = allocate_id(state)
    const placement = placement_of(state, meta, geometry)
    const created = await send_packet(connection, create_window({
      window: xid,
      parent: placement.parent,
      x: placement.x,
      y: placement.y,
      width: geometry.width,
      height: geometry.height,
      border: 0,
      background: 0,
      override_redirect: meta.override_redirect === true,
      event_mask: PROXY_EVENT_MASK,
    }))
    if (created !== null) return created
    const record = {
      window: meta.window,
      xid,
      gc,
      peer: request.peer ?? null,
      meta,
      parent: state.proxies.get(typeof meta.parent === 'string' ? meta.parent : '') ?? null,
      presenter: null,
      signature: property_signature(meta),
      width: geometry.width,
      height: geometry.height,
      placement_x: placement.x,
      placement_y: placement.y,
    }
    state.proxies.set(meta.window, record)
    const props = await apply_properties(state, record, atoms)
    if (props !== null) {
      await send_packet(connection, destroy_window(xid))
      state.proxies.delete(meta.window)
      return props
    }
    const presenter = await create_frame_presenter({
      connection,
      window: xid,
      depth: state.depth,
      transport: state.transport,
      gc,
    })
    if (presenter instanceof Error) {
      await send_packet(connection, destroy_window(xid))
      state.proxies.delete(meta.window)
      return presenter
    }
    record.presenter = presenter
    const mapped = await send_packet(connection, map_window(xid))
    if (mapped !== null) {
      await destroy_local(state, record)
      state.proxies.delete(meta.window)
      return mapped
    }
    return {
      ok: true,
      window: meta.window,
      xid,
      width: geometry.width,
      height: geometry.height,
      override_redirect: meta.override_redirect === true,
      parent: placement.parent,
    }
  }

  const update = async (request = {}) => {
    const meta = request.meta
    if (meta === null || meta === undefined || typeof meta !== 'object' || typeof meta.window !== 'string') {
      return new Error('proxy update needs window metadata')
    }
    const record = state.proxies.get(meta.window)
    if (record === undefined) return new Error(`proxy window not open: ${meta.window}`)
    const geometry = geometry_of(meta)
    if (geometry instanceof Error) return geometry
    record.meta = meta
    const signature = property_signature(meta)
    if (signature !== record.signature) {
      const atoms = await atoms_of(state).catch(the_error)
      if (atoms instanceof Error) return atoms
      const props = await apply_properties(state, record, atoms)
      if (props !== null) return props
      record.signature = signature
    }
    const values = {}
    if (geometry.width !== record.width) values.width = geometry.width
    if (geometry.height !== record.height) values.height = geometry.height
    if (meta.override_redirect === true) {
      const placement = placement_of(state, meta, geometry)
      if (placement.parent === (record.parent?.xid ?? state.connection.root ?? state.connection.screen?.root ?? 0) &&
          (placement.x !== record.placement_x || placement.y !== record.placement_y)) {
        values.x = placement.x
        values.y = placement.y
      }
    }
    if (Object.keys(values).length > 0) {
      const configured = await send_packet(connection, configure_window(record.xid, values))
      if (configured !== null) return configured
      record.width = geometry.width
      record.height = geometry.height
      if (values.x !== undefined) {
        record.placement_x = values.x
        record.placement_y = values.y
      }
    }
    return { ok: true, window: meta.window, xid: record.xid }
  }

  const present = async (request = {}) => {
    const meta = request.metadata ?? request
    const record = state.proxies.get(meta?.window)
    if (record === undefined) return new Error(`proxy window not open: ${meta?.window}`)
    if (record.presenter === null) return new Error(`proxy window has no presenter: ${meta?.window}`)
    const payload = request.payload instanceof Uint8Array ? request.payload : new Uint8Array(0)
    const shown = await record.presenter.paint({ metadata: meta, payload })
    if (shown instanceof Error) return shown
    if (shown?.ok === false) return shown
    return { ok: true, ack: shown?.ack !== false, window: meta.window, serial: meta.serial, transport: shown?.transport }
  }

  const close = async (request = {}) => {
    const window = typeof request === 'string' ? request : request.window
    if (typeof window !== 'string' || window === '') return new Error('proxy close needs a window id')
    const record = state.proxies.get(window)
    if (record === undefined) return { ok: true, window, closed: false }
    for (const [key, entry] of [...state.proxies]) {
      if (key !== window && entry.parent === record) await close({ window: key })
    }
    state.proxies.delete(window)
    const presenter = record.presenter
    record.presenter = null
    let failure = null
    if (presenter !== null && typeof presenter.close === 'function') {
      const closed = await Promise.resolve().then(() => presenter.close()).catch(the_error)
      if (closed instanceof Error) failure = closed
    }
    const destroyed = await send_packet(connection, destroy_window(record.xid))
    if (destroyed !== null) failure = destroyed
    return failure === null ? { ok: true, window, closed: true } : { ok: false, errors: [failure.message] }
  }

  const destroy = async () => {
    state.closed = true
    for (const window of [...state.proxies.keys()]) await close({ window })
    return { ok: true }
  }

  const remote_window = (xid) => {
    for (const record of state.proxies.values()) if (record.xid === xid) return record.window
    return null
  }

  return {
    open,
    update,
    present,
    close,
    destroy,
    connection,
    transport: state.transport,
    local_xid: (window) => state.proxies.get(window)?.xid ?? null,
    remote_window,
    proxies: () => [...state.proxies.values()].map((record) => ({
      window: record.window,
      xid: record.xid,
      parent: record.parent?.xid ?? null,
    })),
  }
}

export { PROXY_ATOM_NAMES, PROXY_EVENT_MASK }
