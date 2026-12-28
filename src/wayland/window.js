// window — X window creation, properties, size hints and destruction for
// Wayland surfaces.

import { has_redirect } from 'rt:x11/server/core/helpers.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { drawable_destroy, notify_mapped, window_background } from '../server/drawables.js'
import { notify_create, notify_destroy, notify_map, notify_property, request_map } from 'rt:x11/server/events.js'
import { change_property, delete_property } from 'rt:x11/server/properties.js'
import { next_id } from 'rt:x11/server/resources.js'
import { clear_shape, set_shape } from 'rt:x11/server/shapes.js'
import { absolute_position, create_window, destroy_subtree, map_one, root_window } from 'rt:x11/server/windows.js'
import { apply_xdnd_aware } from './xdnd.js'

export const NULL_SIZE = Object.freeze({ width: 640, height: 480 })
const ID_MASK = 0x1fffff
const MAX_REQUEST_WORDS = 65535
const PSize = 8
const PMinSize = 16
const PMaxSize = 32
const encoder = new TextEncoder()

const positive = (value) => (Number.isFinite(value) && value > 0 ? Math.trunc(value) : null)

const set_property = (state, window, name, type, format, data) => {
  const atom = state.atoms.intern(name)
  change_property(state, window, atom, state.atoms.intern(type), format, data, 0)
  notify_property(state, window, atom, state.time, false)
}

const set_text = (state, window, name, type, text) =>
  set_property(state, window, name, type, 8, encoder.encode(text))

export const apply_title = (state, window, title) => {
  if (window === null || title === '') return window
  set_text(state, window, '_NET_WM_NAME', 'UTF8_STRING', title)
  set_text(state, window, 'WM_NAME', 'STRING', title)
  return window
}

export const apply_app_id = (state, window, app_id) => {
  if (window === null || app_id === '') return window
  const name = encoder.encode(app_id)
  const data = new Uint8Array(name.length * 2 + 2)
  data.set(name, 0)
  data.set(name, name.length + 1)
  set_property(state, window, 'WM_CLASS', 'STRING', 8, data)
  return window
}

const normal_hints = (window, hints = {}) => {
  const width = positive(hints.width) ?? window.width
  const height = positive(hints.height) ?? window.height
  const minWidth = positive(hints.minWidth)
  const minHeight = positive(hints.minHeight)
  const maxWidth = positive(hints.maxWidth)
  const maxHeight = positive(hints.maxHeight)
  let flags = PSize
  if (minWidth !== null || minHeight !== null) flags |= PMinSize
  if (maxWidth !== null || maxHeight !== null) flags |= PMaxSize
  const bytes = new Uint8Array(72)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, flags, true)
  view.setUint32(12, width, true)
  view.setUint32(16, height, true)
  if (minWidth !== null) view.setUint32(20, minWidth, true)
  if (minHeight !== null) view.setUint32(24, minHeight, true)
  if (maxWidth !== null) view.setUint32(28, maxWidth, true)
  if (maxHeight !== null) view.setUint32(32, maxHeight, true)
  return bytes
}

export const apply_size_hints = (state, window, hints = {}) => {
  if (window === null) return window
  set_property(state, window, 'WM_NORMAL_HINTS', 'WM_SIZE_HINTS', 32, normal_hints(window, hints))
  return window
}

const u32_bytes = (values) => {
  const bytes = new Uint8Array(values.length * 4)
  const view = new DataView(bytes.buffer)
  values.forEach((value, index) => view.setUint32(index * 4, value >>> 0, true))
  return bytes
}

const atom_list = (state, names) => u32_bytes(names.map((name) => state.atoms.intern(name)))

const delete_prop = (state, window, name) => {
  const atom = state.atoms.intern(name)
  delete_property(window, atom)
  notify_property(state, window, atom, state.time, true)
}

export const apply_window_type = (state, window, names) => {
  if (window === null) return window
  set_property(state, window, '_NET_WM_WINDOW_TYPE', 'ATOM', 32, atom_list(state, names))
  return window
}

export const apply_parent = (state, window, parentWindow) => {
  if (window === null) return window
  if (parentWindow === null || parentWindow === undefined) {
    delete_prop(state, window, 'WM_TRANSIENT_FOR')
    apply_window_type(state, window, ['_NET_WM_WINDOW_TYPE_NORMAL'])
    return window
  }
  set_property(state, window, 'WM_TRANSIENT_FOR', 'WINDOW', 32, u32_bytes([parentWindow.id]))
  apply_window_type(state, window, ['_NET_WM_WINDOW_TYPE_DIALOG'])
  return window
}

export const apply_input_region = (state, window, rects) => {
  if (window === null) return window
  if (rects === null || rects === undefined || rects.length === 0) clear_shape(window, 'input')
  else set_shape(window, 'input', rects.map((box) => ({ x: box.x, y: box.y, width: box.width, height: box.height })))
  return window
}

export const apply_opaque_region = (state, window, rects) => {
  if (window === null) return window
  if (rects === null || rects === undefined || rects.length === 0) {
    delete_prop(state, window, '_NET_WM_OPAQUE_REGION')
    return window
  }
  const values = rects.flatMap((box) => [box.x, box.y, box.width, box.height])
  set_property(state, window, '_NET_WM_OPAQUE_REGION', 'CARDINAL', 32, u32_bytes(values))
  return window
}

// Wayland has no client fd in this server, so its windows belong to one
// server-owned client record. It never reads or writes; fd -1 keeps poll away.
export const wayland_client = (state) => {
  if (state.waylandClient !== undefined) return state.waylandClient
  const id = state.nextClientId === 0 ? 1 : state.nextClientId
  state.nextClientId = id + 1
  const client = {
    id,
    fd: -1,
    peer: 'wayland',
    base: state.nextClientBase * id,
    mask: ID_MASK,
    shift: 0,
    next: 0,
    sequence: 0,
    little: true,
    setupDone: true,
    maxRequestWords: MAX_REQUEST_WORDS,
    bigRequests: false,
    input: new Uint8Array(0),
    out: [],
    outFds: [],
    fds: [],
    pending: new Uint8Array(0),
    closed: false,
    authName: '',
  }
  state.clients.push(client)
  state.waylandClient = client
  return client
}

export const create_window_for = (state, entry) => {
  if (entry.cursor === true || entry.kind === 'cursor') return null
  if (entry.window !== null) return entry.window
  const parent = root_window(state)
  const window = create_window(state, entry.client, parent, next_id(entry.client), {
    x: 0,
    y: 0,
    width: NULL_SIZE.width,
    height: NULL_SIZE.height,
    borderWidth: 0,
    depth: 0,
    windowClass: 1,
    visual: state.screen.rootVisual,
    attributes: { overrideRedirect: false, backgroundNone: false, backgroundPixel: 0 },
  })
  entry.window = window
  window_background(state, window)
  apply_xdnd_aware(state, window)
  notify_create(state, parent, window)
  return window
}

export const map_direct = (state, window) => {
  map_one(state, window)
  notify_map(state, window)
  notify_mapped(state, window)
}

export const promote = (state, entry) => {
  if (entry.toplevel !== true || entry.promoted === true || entry.window === null) return
  entry.promoted = true
  const root = root_window(state)
  if (has_redirect(state, root, entry.client)) request_map(state, entry.window)
  else map_direct(state, entry.window)
}

export const resize_entry_window = (state, entry, width, height) => {
  const window = entry.window === null ? null : state.resources.get(entry.window.id)
  if (window === null || window === undefined) return
  if (window.width === width && window.height === height) return
  window.width = width
  window.height = height
}

const destroy_one = (state, window, silent = false) => {
  const origin = absolute_position(state, window)
  if (!silent) notify_destroy(state, window)
  destroy_subtree(state, window, destroy_one)
  drawable_destroy(state, window)
  mark_damage(state, state.screen.root, origin.x, origin.y, window.width, window.height)
}

export const destroy_entry_window = (state, entry) => {
  const window = entry.window === null ? null : state.resources.get(entry.window.id)
  if (window !== null && window !== undefined) destroy_one(state, window)
  entry.window = null
}
