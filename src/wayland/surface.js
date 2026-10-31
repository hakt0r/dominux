// surface — map Wayland surfaces onto dominux X windows.

import { dlopen } from 'rt:ffi'
import { env } from 'rt:io'
import { load_shim } from '../backend/shim.js'
import { has_redirect } from '../server/core/helpers.js'
import { mark_damage } from '../server/damage.js'
import { drawable_destroy, drawable_image, notify_mapped, window_background } from '../server/drawables.js'
import { notify_create, notify_destroy, notify_map, notify_property, request_map } from '../server/events.js'
import { change_property } from '../server/properties.js'
import { renderer_of } from '../server/render_ops.js'
import { next_id } from '../server/resources.js'
import { absolute_position, create_window, destroy_subtree, map_one, root_window } from '../server/windows.js'
import { EVENT_TYPES } from './events.js'

const LIBRARY = 'libdominux-wl.so.1'
const NULL_SIZE = Object.freeze({ width: 640, height: 480 })
const ID_MASK = 0x1fffff
const MAX_REQUEST_WORDS = 65535
const PSize = 8
const PMinSize = 16
const PMaxSize = 32

const SYMBOLS = Object.freeze([
  ['configure', 'dxwl_configure', 'i32(i32,i32,i32,i32,i32)'],
  ['frame_done', 'dxwl_frame_done', 'i32(i32,i32,i32)'],
  ['release_buffer', 'dxwl_release_buffer', 'i32(i32)'],
  ['close_surface', 'dxwl_close_surface', 'i32(i32)'],
  ['buffer_copy', 'dxwl_buffer_copy', 'i32(i32,ptr,i32)'],
])

const encoder = new TextEncoder()
const noop = () => {}
const the_null = () => null
const the_error = (error) => error

const candidates_of = (library) =>
  library === LIBRARY
    ? [env('DOMINUX_WL'), LIBRARY, 'native/libdominux-wl.so.1', 'projects/dominux/native/libdominux-wl.so.1'].filter(Boolean)
    : [library]

const open_library = async (library) => {
  let failure = null
  const remember = (error) => (failure = error, null)
  for (const candidate of candidates_of(library)) {
    const opened = await dlopen(candidate).catch(remember)
    if (opened !== null) return opened
  }
  throw failure ?? new Error(`cannot open ${library}`)
}

const bind = async (lib, [key, name, signature]) => {
  const symbol = await lib.symbol(name, signature)
  return [key, (...args) => symbol.call(...args)]
}

export const open_commands = async (library = LIBRARY) => {
  const lib = await open_library(library).catch(the_null)
  if (lib === null) return null
  const entries = await Promise.all(SYMBOLS.map((symbol) => bind(lib, symbol))).catch(the_error)
  if (entries instanceof Error) {
    await lib.close().catch(noop)
    return null
  }
  return Object.fromEntries(entries)
}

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

// Wayland has no client fd in this server, so its windows belong to one
// server-owned client record. It never reads or writes; fd -1 keeps poll away.
const wayland_client = (state) => {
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

const create_window_for = (state, entry) => {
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
  notify_create(state, parent, window)
  return window
}

const map_direct = (state, window) => {
  map_one(state, window)
  notify_map(state, window)
  notify_mapped(state, window)
}

const promote = (state, entry) => {
  if (entry.toplevel !== true || entry.promoted === true || entry.window === null) return
  entry.promoted = true
  const root = root_window(state)
  if (has_redirect(state, root, entry.client)) request_map(state, entry.window)
  else map_direct(state, entry.window)
}

const destroy_one = (state, window, silent = false) => {
  const origin = absolute_position(state, window)
  if (!silent) notify_destroy(state, window)
  destroy_subtree(state, window, destroy_one)
  drawable_destroy(state, window)
  mark_damage(state, state.screen.root, origin.x, origin.y, window.width, window.height)
}

const destroy_entry_window = (state, entry) => {
  const window = entry.window === null ? null : state.resources.get(entry.window.id)
  if (window !== null && window !== undefined) destroy_one(state, window)
  entry.window = null
}

const close_entry = (commands, entry) => {
  if (entry.closed) return null
  entry.closed = true
  entry.shown = false
  return commands.close_surface(entry.id).catch(the_error)
}

const sync_entry = async (state, surfaces, commands, entry) => {
  if (entry.closed) return
  if (entry.window === null) return
  const window = state.resources.get(entry.window.id)
  if (window === null || window === undefined) {
    await commands.close_surface(entry.id).catch(the_error)
    surfaces.delete(entry.id)
    entry.window = null
    return
  }
  promote(state, entry)
  if (!window.mapped) {
    if (entry.shown) await close_entry(commands, entry)
    return
  }
  entry.shown = true
  const size = { width: window.width, height: window.height }
  if (entry.size !== null && entry.size.width === size.width && entry.size.height === size.height) return
  entry.size = size
  await commands.configure(entry.id, size.width, size.height, 0, 0).catch(the_error)
}

const commit_buffer = async (state, entry, commands, event) => {
  if (entry.window === null || event.b <= 0 || !(event.width > 0) || !(event.height > 0)) return
  entry.buffer = { id: event.b, width: event.width, height: event.height }
  const window = state.resources.get(entry.window.id)
  if (window === null || window === undefined) return commands.release_buffer(event.b).catch(the_error)
  const shim = await load_shim().catch(the_null)
  const renderer = renderer_of(state)
  if (shim === null || renderer === null) return commands.release_buffer(event.b).catch(the_error)
  const stride = event.width * 4
  const size = stride * event.height
  const destination = await shim.alloc(size).catch(the_null)
  if (destination === null) return commands.release_buffer(event.b).catch(the_error)
  const copied = await commands.buffer_copy(event.b, destination, stride).catch(the_error)
  if (copied === 0) {
    const bytes = await shim.read_bytes(destination, size).catch(the_null)
    const image = drawable_image(state, window)
    if (bytes !== null && image !== null) {
      const width = Math.min(event.width, window.width)
      const height = Math.min(event.height, window.height)
      renderer.queue({ kind: 'upload', image, x: 0, y: 0, width, height, stride, bytes })
      mark_damage(state, window.id, 0, 0, width, height)
    }
  }
  await shim.free(destination).catch(noop)
  await commands.release_buffer(event.b).catch(the_error)
}

const forget_buffer = (surfaces, buffer) => {
  for (const entry of surfaces.values()) {
    if (entry.buffer?.id === buffer) entry.buffer = null
  }
  return null
}

const frame_time = () => Date.now() | 0

const queue_frame = (commands, entry, callback) => {
  if (entry.frame === null) {
    entry.frame = callback
    return null
  }
  const previous = entry.frame
  entry.frame = callback
  return commands.frame_done(entry.id, previous, frame_time()).catch(the_error)
}

const remove_surface = (state, surfaces, id) => {
  const entry = surfaces.get(id)
  if (entry === undefined) return null
  surfaces.delete(id)
  if (entry.window !== null) destroy_entry_window(state, entry)
  entry.buffer = null
  entry.frame = null
  return null
}

const complete_frames = async (surfaces, commands) => {
  const now = frame_time()
  for (const entry of [...surfaces.values()]) {
    if (entry.frame === null) continue
    const callback = entry.frame
    entry.frame = null
    await commands.frame_done(entry.id, callback, now).catch(the_error)
  }
}

export const create_surface_mapper = (state, commands) => {
  const surfaces = new Map()
  const entry_for = (id) => {
    let entry = surfaces.get(id)
    if (entry === undefined) {
      entry = {
        id,
        client: wayland_client(state),
        window: null,
        buffer: null,
        size: null,
        toplevel: false,
        promoted: false,
        shown: false,
        closed: false,
        frame: null,
      }
      surfaces.set(id, entry)
    }
    return entry
  }
  const handle = (event) => {
    switch (event.type) {
      case EVENT_TYPES.SURFACE_NEW: return create_window_for(state, entry_for(event.a))
      case EVENT_TYPES.SURFACE_DEL: return remove_surface(state, surfaces, event.a)
      case EVENT_TYPES.TOPLEVEL: {
        const entry = entry_for(event.a)
        create_window_for(state, entry)
        apply_app_id(state, entry.window, event.text)
        apply_size_hints(state, entry.window)
        entry.toplevel = true
        return null
      }
      case EVENT_TYPES.TITLE: {
        const entry = entry_for(event.a)
        apply_title(state, entry.window, event.text)
        return null
      }
      case EVENT_TYPES.BUFFER: {
        const entry = entry_for(event.a)
        entry.buffer = { id: event.b, width: event.width, height: event.height }
        return null
      }
      case EVENT_TYPES.COMMIT: return commit_buffer(state, entry_for(event.a), commands, event)
      case EVENT_TYPES.BUFFER_GONE: return forget_buffer(surfaces, event.a)
      case EVENT_TYPES.FRAME: return queue_frame(commands, entry_for(event.a), event.b)
      default: return null
    }
  }
  const sync = async (target = state) => {
    for (const entry of [...surfaces.values()]) await sync_entry(target, surfaces, commands, entry)
  }
  const present = () => complete_frames(surfaces, commands)
  return { surfaces, handle, sync, present }
}
