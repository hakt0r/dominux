// surface — map Wayland surfaces onto dominux X windows.

import { dlopen } from 'rt:ffi'
import { env } from 'rt:io'
import { load_shim } from '../backend/shim.js'
import { sixths_from_milli } from '../display.js'
import { has_redirect } from 'rt:x11/server/core/helpers.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { drawable_destroy, drawable_image, notify_mapped, window_background } from '../server/drawables.js'
import { notify_create, notify_destroy, notify_map, notify_property, request_map } from 'rt:x11/server/events.js'
import { change_property } from 'rt:x11/server/properties.js'
import { image as paint_image, renderer_of } from '../server/render_ops.js'
import { next_id } from 'rt:x11/server/resources.js'
import { absolute_position, create_window, destroy_subtree, map_one, raise_window, root_window } from 'rt:x11/server/windows.js'
import { EVENT_TYPES } from './events.js'
import { drop_plane, plane_image } from './dmabuf.js'
import { create_frame_clock } from './frames.js'

const LIBRARY = 'libdominux-wl.so.1'
const NULL_SIZE = Object.freeze({ width: 640, height: 480 })
const ID_MASK = 0x1fffff
const MAX_REQUEST_WORDS = 65535
const BASE_DPI = 96
const MM_PER_INCH = 25.4
const MIN_SCALE = 120
const MAX_SCALE = 360
const PSize = 8
const PMinSize = 16
const PMaxSize = 32

const SYMBOLS = Object.freeze([
  ['configure', 'dxwl_configure', 'i32(i32,i32,i32,i32,i32)'],
  ['frame_done', 'dxwl_frame_done', 'i32(i32,i32,i32)'],
  ['release_buffer', 'dxwl_release_buffer', 'i32(i32)'],
  ['close_surface', 'dxwl_close_surface', 'i32(i32)'],
  ['buffer_copy', 'dxwl_buffer_copy', 'i32(i32,ptr,i32)'],
  ['buffer_fd', 'dxwl_buffer_fd', 'i32(i32,ptr,ptr,ptr,ptr,ptr)'],
  ['popup_done', 'dxwl_popup_done', 'i32(i32)'],
  ['decoration', 'dxwl_decoration', 'i32(i32,i32)'],
  ['surface_scale', 'dxwl_surface_scale', 'i32(i32,i32)'],
  ['output', 'dxwl_output', 'i32(i32,i32,i32,str,str,str)'],
  ['presentation_done', 'dxwl_presentation_done', 'i32(i32,i32,i32,i32,i32,i32,i32,i32)'],
])

const OPTIONAL = new Set(['buffer_fd', 'popup_done', 'decoration', 'surface_scale', 'output', 'presentation_done'])
const encoder = new TextEncoder()
const noop = () => {}
const the_null = () => null
const the_error = (error) => error
const unavailable = () => Promise.resolve(0)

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
  const symbol = await lib.symbol(name, signature).catch(the_null)
  if (symbol !== null) return [key, (...args) => symbol.call(...args)]
  return OPTIONAL.has(key) ? [key, unavailable] : [key, null]
}

export const open_commands = async (library = LIBRARY) => {
  const lib = await open_library(library).catch(the_null)
  if (lib === null) return null
  const entries = await Promise.all(SYMBOLS.map((symbol) => bind(lib, symbol))).catch(the_error)
  if (entries instanceof Error || entries.some(([, call]) => call === null)) {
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

const entry_for = (surfaces, state, id) => {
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
      kind: 'plain',
      parent: null,
      x: 0,
      y: 0,
      canvas: null,
      decorated: false,
      plane: null,
      source: null,
    }
    surfaces.set(id, entry)
  }
  return entry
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

const intersect_box = (left, right) => {
  const x = Math.max(left.x, right.x)
  const y = Math.max(left.y, right.y)
  const rightEdge = Math.min(left.x + left.width, right.x + right.width)
  const bottom = Math.min(left.y + left.height, right.y + right.height)
  return rightEdge > x && bottom > y ? { x, y, width: rightEdge - x, height: bottom - y } : null
}

// The X window that actually backs a surface, and the surface origin inside it.
const backing_of = (state, surfaces, entry) => {
  let x = 0
  let y = 0
  let clip = null
  let current = entry
  while (current !== null && current !== undefined) {
    if (current.window !== null) {
      const window = state.resources.get(current.window.id)
      if (window === undefined || window === null) return null
      const bounds = { x: 0, y: 0, width: window.width, height: window.height }
      const visible = clip === null ? bounds : intersect_box(bounds, clip)
      return visible === null ? null : { window, x, y, clip: visible }
    }
    x += current.x
    y += current.y
    if (current.canvas !== null) {
      const box = { x, y, width: current.canvas.width, height: current.canvas.height }
      clip = clip === null ? box : intersect_box(clip, box)
      if (clip === null) return null
    }
    current = current.parent === null ? null : surfaces.get(current.parent)
  }
  return null
}

const drop_source = (state, entry) => {
  if (entry.source === null) return
  const renderer = renderer_of(state)
  if (renderer !== null) renderer.free_image(entry.source.image)
  entry.source = null
}

const surface_source = (state, entry, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  if (entry.source !== null && entry.source.width === width && entry.source.height === height) return entry.source.image
  drop_source(state, entry)
  const image = renderer.image(width, height)
  if (image === null || image === undefined || image instanceof Error) return null
  entry.source = { image, width, height }
  return image
}

const paint_source = (state, target, source, width, height) => {
  const dst = { x: target.x, y: target.y, width, height }
  const visible = intersect_box(dst, target.clip)
  if (visible === null) return
  paint_image(state, target.window, source, { x: 0, y: 0, width, height }, dst, 'over', { clip: target.clip })
  mark_damage(state, target.window.id, visible.x, visible.y, visible.width, visible.height)
}

const paint_bytes = (state, entry, target, event, bytes) => {
  const renderer = renderer_of(state)
  if (renderer === null) return
  const stride = event.width * 4
  if (target.x === 0 && target.y === 0) {
    const visible = intersect_box({ x: 0, y: 0, width: event.width, height: event.height }, target.clip)
    if (visible === null) return
    const image = drawable_image(state, target.window)
    if (image === null) return
    renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: visible.width, height: visible.height, stride, bytes })
    mark_damage(state, target.window.id, 0, 0, visible.width, visible.height)
    return
  }
  const source = surface_source(state, entry, event.width, event.height)
  if (source === null) return
  renderer.queue({ kind: 'upload', image: source, x: 0, y: 0, width: event.width, height: event.height, stride, bytes })
  paint_source(state, target, source, event.width, event.height)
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

const screen_dpi = (state) => {
  const width = state.screen?.width ?? 0
  const mmWidth = state.screen?.mmWidth ?? 0
  return width > 0 && mmWidth > 0 ? (width * MM_PER_INCH) / mmWidth : BASE_DPI
}

const clamp_scale = (value) => Math.max(MIN_SCALE, Math.min(MAX_SCALE, value))

const live_milli = (state) => {
  const milli = Number(state.scale?.milli)
  return Number.isFinite(milli) && milli > 0 ? milli : null
}

export const session_scale = (state) => {
  const milli = live_milli(state)
  if (milli !== null) return clamp_scale(sixths_from_milli(milli))
  const configured = Number(state.config?.dpi)
  const dpi = Number.isFinite(configured) && configured > 0 ? configured : screen_dpi(state)
  return clamp_scale(Math.round((dpi / BASE_DPI) * MIN_SCALE))
}

export const output_scale = (state) => {
  const milli = live_milli(state)
  const ratio = milli !== null ? milli / 1000 : session_scale(state) / MIN_SCALE
  return Math.max(1, Math.round(ratio))
}

export const output_update = (state, commands) => {
  if (typeof commands?.output !== 'function') return Promise.resolve(0)
  const width = positive(state.screen?.width) ?? NULL_SIZE.width
  const height = positive(state.screen?.height) ?? NULL_SIZE.height
  return commands.output(width, height, output_scale(state), 'dominux', 'dominux', 'dominux display')
}

const decorate = async (state, commands, entry) => {
  if (entry.decorated) return
  entry.decorated = true
  await commands.decoration(entry.id, 1).catch(the_error)
  await commands.surface_scale(entry.id, session_scale(state)).catch(the_error)
}

const sync_entry = async (state, surfaces, frames, commands, entry) => {
  if (entry.closed) return
  if (entry.window === null) return
  const window = state.resources.get(entry.window.id)
  if (window === null || window === undefined) {
    surfaces.delete(entry.id)
    frames.forget(entry.id)
    entry.window = null
    drop_plane(state, entry)
    const command = entry.kind === 'popup' ? commands.popup_done : commands.close_surface
    await command(entry.id).catch(the_error)
    return
  }
  promote(state, entry)
  if (!window.mapped) {
    if (entry.shown) await close_entry(commands, entry)
    return
  }
  entry.shown = true
  if (entry.toplevel !== true) return
  await decorate(state, commands, entry)
  const size = { width: window.width, height: window.height }
  if (entry.size !== null && entry.size.width === size.width && entry.size.height === size.height) return
  entry.size = size
  await commands.configure(entry.id, size.width, size.height, 0, 0).catch(the_error)
}

const copy_buffer = async (state, entry, target, commands, event) => {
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
    if (bytes !== null) paint_bytes(state, entry, target, event, bytes)
  }
  await shim.free(destination).catch(noop)
  return commands.release_buffer(event.b).catch(the_error)
}

const resize_popup = (state, entry, event) => {
  const window = entry.window === null ? null : state.resources.get(entry.window.id)
  if (window === null || window === undefined) return
  if (window.width === event.width && window.height === event.height) return
  window.width = event.width
  window.height = event.height
}

const commit_buffer = async (state, surfaces, entry, commands, event) => {
  if (event.b <= 0 || !(event.width > 0) || !(event.height > 0)) return
  entry.buffer = { id: event.b, width: event.width, height: event.height }
  entry.canvas = { width: event.width, height: event.height }
  if (entry.kind === 'popup') resize_popup(state, entry, event)
  const target = backing_of(state, surfaces, entry)
  if (target === null) return commands.release_buffer(event.b).catch(the_error)
  const image = await plane_image(state, entry, commands, event.b)
  if (image !== null) {
    paint_source(state, target, image, image.width, image.height)
    return commands.release_buffer(event.b).catch(the_error)
  }
  return copy_buffer(state, entry, target, commands, event)
}

const attach_subsurface = (state, surfaces, event) => {
  const entry = entry_for(surfaces, state, event.a)
  const parent = entry_for(surfaces, state, event.b)
  destroy_entry_window(state, entry)
  entry.kind = 'subsurface'
  entry.parent = parent.id
  entry.toplevel = false
  entry.promoted = false
  entry.x = 0
  entry.y = 0
  return null
}

const place_subsurface = (state, surfaces, event) => {
  const entry = entry_for(surfaces, state, event.a)
  entry.x = event.c
  entry.y = event.d
  return null
}

const popup_origin = (state, surfaces, parent) => {
  const backing = backing_of(state, surfaces, parent)
  if (backing === null) return { x: 0, y: 0 }
  const origin = absolute_position(state, backing.window)
  return { x: origin.x + backing.x, y: origin.y + backing.y }
}

const create_popup = (state, surfaces, event) => {
  const entry = entry_for(surfaces, state, event.a)
  const parent = entry_for(surfaces, state, event.b)
  const window = create_window_for(state, entry)
  window.attributes.overrideRedirect = true
  entry.kind = 'popup'
  entry.parent = parent.id
  entry.toplevel = false
  entry.promoted = false
  entry.x = event.c
  entry.y = event.d
  entry.size = null
  const origin = popup_origin(state, surfaces, parent)
  window.x = origin.x + event.c
  window.y = origin.y + event.d
  raise_window(state, window)
  map_direct(state, window)
  return null
}

const finish_popup = (state, surfaces, frames, commands, id) => {
  const entry = surfaces.get(id)
  if (entry === undefined || entry.closed) return null
  entry.closed = true
  entry.shown = false
  if (entry.window !== null) destroy_entry_window(state, entry)
  drop_plane(state, entry)
  drop_source(state, entry)
  surfaces.delete(id)
  frames.forget(id)
  return commands.popup_done(id).catch(the_error)
}

const forget_buffer = (state, surfaces, buffer) => {
  for (const entry of surfaces.values()) {
    if (entry.buffer?.id === buffer) entry.buffer = null
    if (entry.plane?.buffer === buffer) drop_plane(state, entry)
  }
  return null
}

const remove_surface = (state, surfaces, frames, id) => {
  const entry = surfaces.get(id)
  if (entry === undefined) return null
  surfaces.delete(id)
  frames.forget(id)
  if (entry.window !== null) destroy_entry_window(state, entry)
  drop_plane(state, entry)
  drop_source(state, entry)
  entry.buffer = null
  return null
}

export const create_surface_mapper = (state, commands) => {
  const surfaces = new Map()
  const frames = create_frame_clock(state, commands)
  const entry = (id) => entry_for(surfaces, state, id)
  const handle = (event) => {
    switch (event.type) {
      case EVENT_TYPES.SURFACE_NEW: return create_window_for(state, entry(event.a))
      case EVENT_TYPES.SURFACE_DEL: return remove_surface(state, surfaces, frames, event.a)
      case EVENT_TYPES.TOPLEVEL: {
        const item = entry(event.a)
        create_window_for(state, item)
        apply_app_id(state, item.window, event.text)
        apply_size_hints(state, item.window)
        item.toplevel = true
        item.kind = 'toplevel'
        return null
      }
      case EVENT_TYPES.TITLE: {
        const item = entry(event.a)
        apply_title(state, item.window, event.text)
        return null
      }
      case EVENT_TYPES.BUFFER: {
        const item = entry(event.a)
        item.buffer = { id: event.b, width: event.width, height: event.height }
        return null
      }
      case EVENT_TYPES.COMMIT: {
        const item = entry(event.a)
        return commit_buffer(state, surfaces, item, commands, event).then(() => frames.commit(item.id))
      }
      case EVENT_TYPES.BUFFER_GONE: return forget_buffer(state, surfaces, event.a)
      case EVENT_TYPES.FRAME: return frames.request(event.a, event.b)
      case EVENT_TYPES.PRESENTATION: return frames.feedback(event.a, event.b)
      case EVENT_TYPES.SUBSURFACE: return attach_subsurface(state, surfaces, event)
      case EVENT_TYPES.SUBSURFACE_PLACE: return place_subsurface(state, surfaces, event)
      case EVENT_TYPES.POPUP: return create_popup(state, surfaces, event)
      case EVENT_TYPES.POPUP_DONE: return finish_popup(state, surfaces, frames, commands, event.a)
      default: return null
    }
  }
  const sync = async (target = state) => {
    for (const item of [...surfaces.values()]) await sync_entry(target, surfaces, frames, commands, item)
  }
  const present = () => frames.present()
  return { surfaces, handle, sync, present, frames }
}
