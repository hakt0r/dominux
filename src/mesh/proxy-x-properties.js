import { attempt } from '../async.js'
import {
  change_property_bytes,
  change_property_string,
  change_property_u32,
  destroy_window,
  EVENT_MASK,
} from 'rt:x11/wire.js'
export const DEFAULT_DEPTH = 24
export const DEFAULT_ID_START = 0x100000
export const DEFAULT_ID_BASE = 0x400000
export const DEFAULT_ID_MASK = 0x1fffff
const STRING_BYTES = 8
const SIZE_HINTS_ITEMS = 18
export const PROXY_ATOM_NAMES = Object.freeze([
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
export const PROXY_EVENT_MASK = EVENT_MASK.KEY_PRESS | EVENT_MASK.KEY_RELEASE |
  EVENT_MASK.BUTTON_PRESS | EVENT_MASK.BUTTON_RELEASE |
  EVENT_MASK.POINTER_MOTION | EVENT_MASK.BUTTON_MOTION |
  EVENT_MASK.ENTER_WINDOW | EVENT_MASK.LEAVE_WINDOW |
  EVENT_MASK.FOCUS_CHANGE | EVENT_MASK.STRUCTURE_NOTIFY |
  EVENT_MASK.EXPOSE | EVENT_MASK.PROPERTY_CHANGE
const PMIN_SIZE = 1 << 4
const PMAX_SIZE = 1 << 5
export const send_packet = async (connection, packet) => {
  if (connection === null || connection === undefined || typeof connection.send !== 'function') {
    return new Error('mesh x proxy: the X connection cannot send requests')
  }
  const result = await attempt(() => connection.send(packet))
  return result instanceof Error ? result : null
}
export const geometry_of = (meta) => {
  const geometry = meta?.geometry
  if (geometry === null || geometry === undefined) return new Error('proxy window metadata has no geometry')
  if (
    !Number.isInteger(geometry.width) || geometry.width <= 0 ||
    !Number.isInteger(geometry.height) || geometry.height <= 0
  ) {
    return new Error('proxy window geometry must have positive integer dimensions')
  }
  return {
    x: Number.isInteger(geometry.x) ? geometry.x : 0,
    y: Number.isInteger(geometry.y) ? geometry.y : 0,
    width: geometry.width,
    height: geometry.height,
  }
}
export const property_signature = (meta) =>
  JSON.stringify({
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
export const allocate_id = (state) => {
  const base = state.connection.id_base ?? DEFAULT_ID_BASE
  const mask = state.connection.id_mask ?? DEFAULT_ID_MASK
  const id = ((base & ~mask) | (state.next_id & mask)) >>> 0
  state.next_id = (state.next_id + 1) & mask
  if (state.next_id === 0) state.next_id = 1
  return id
}
const parent_of = (state, meta) => {
  const reference = typeof meta?.parent === 'string' ? meta.parent : null
  if (reference === null) return null
  const record = state.proxies.get(reference)
  return record === undefined || record === null ? null : record
}
export const placement_of = (state, meta, geometry) => {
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
const apply_title = async (state, record, atoms) => {
  const title = typeof record.meta.title === 'string' ? record.meta.title : ''
  if (title === '') return null
  const sent_name = await send_packet(
    state.connection,
    change_property_string(record.xid, atoms._NET_WM_NAME, atoms.UTF8_STRING, title),
  )
  if (sent_name !== null) return sent_name
  return await send_packet(
    state.connection,
    change_property_string(record.xid, atoms.WM_NAME, atoms.STRING, title),
  )
}
const apply_class = async (state, record, atoms) => {
  const klass = class_bytes(record.meta)
  if (klass === null) return null
  return await send_packet(
    state.connection,
    change_property_bytes({
      window: record.xid,
      property: atoms.WM_CLASS,
      type: atoms.STRING,
      format: STRING_BYTES,
      data: klass,
    }),
  )
}
const apply_type = async (state, record, atoms) => {
  const meta = record.meta
  const type_name = TYPE_ATOMS[meta.wm_type] ?? (meta.override_redirect === true ? TYPE_ATOMS.popup : TYPE_ATOMS.normal)
  const type_atom = atoms[type_name] ?? 0
  if (type_atom === 0) return null
  return await send_packet(
    state.connection,
    change_property_u32(record.xid, atoms._NET_WM_WINDOW_TYPE, atoms.ATOM, [type_atom]),
  )
}
const apply_transient = async (state, record, atoms) => {
  const meta = record.meta
  const reference = typeof meta.transient_for === 'string' ? meta.transient_for : null
  const transient = reference === null ? null : state.proxies.get(reference) ?? null
  if (transient === null || transient.xid === record.xid) return null
  return await send_packet(
    state.connection,
    change_property_u32(record.xid, atoms.WM_TRANSIENT_FOR, atoms.WINDOW, [transient.xid]),
  )
}
const apply_hints = async (state, record, atoms) => {
  const hints = size_hint_values(record.meta)
  if (hints === null) return null
  return await send_packet(
    state.connection,
    change_property_u32(record.xid, atoms.WM_NORMAL_HINTS, atoms.WM_SIZE_HINTS, hints),
  )
}
const PROPERTY_APPLIERS = Object.freeze([apply_title, apply_class, apply_type, apply_transient, apply_hints])
export const apply_properties = async (state, record, atoms) => {
  for (const apply of PROPERTY_APPLIERS) {
    const error = await apply(state, record, atoms)
    if (error !== null) return error
  }
  return null
}
export const destroy_local = async (state, record) => {
  const presenter = record.presenter
  record.presenter = null
  if (presenter !== null && typeof presenter.close === 'function') {
    await attempt(() => presenter.close())
  }
  await send_packet(state.connection, destroy_window(record.xid))
}
