// nested — dominux composited into a window of the host X server. libxcb
// supplies the connection, setup wire layout and file descriptor; Xlib drives
// the window, input events and PutImage on that same connection (xcb's create
// and put requests need more arguments than the FFI dispatches). The CPU
// surface is read back as BGRA and blitted with XPutImage.

import { dlopen, isPointer, pointerHandle } from 'rt:ffi'
import { env, writeFile } from 'rt:io'
import { install_software } from './vk/software.js'
import { compose } from './compositor.js'
import { set_cursor } from './cursor.js'
import { motion, button, key as key_event } from '../server/input.js'
import { take_pending } from '../server/damage.js'
import { scene_signature } from '../server/windows.js'
import { KEYCODE_MIN, KEYCODE_MAX } from '../server/keymap.js'
import { load_shim, NULL, read_bytes, write_bytes } from './shim.js'

const PROP_MODE_REPLACE = 0
const ZPIXMAP = 2
const BITMAP_PAD = 32
const EVENT_LIMIT = 64
const EVENT_BYTES = 96
const XEVENT_BYTES = 192
const TIME_OFFSET = 56
const COORD_OFFSET = 64
const KEYCODE_OFFSET = 84
const DEFAULT_DUMP_EVERY = 30
const KEY_PRESS = 2
const KEY_RELEASE = 3
const BUTTON_PRESS = 4
const BUTTON_RELEASE = 5
const MOTION_NOTIFY = 6
const EXPOSE = 12
const EVENT_MASK = 0x00000001 | 0x00000002 | 0x00000004 | 0x00000008 | 0x00000040 | 0x00008000 | 0x00020000

const XCB = Object.freeze({
  xcb_get_setup: ['xcb_get_setup', 'ptr(ptr)'],
  xcb_get_file_descriptor: ['xcb_get_file_descriptor', 'i32(ptr)'],
})

const X11 = Object.freeze({
  xopen_display: ['XOpenDisplay', 'ptr(ptr)'],
  xclose_display: ['XCloseDisplay', 'i32(ptr)'],
  xdefault_visual: ['XDefaultVisual', 'ptr(ptr, i32)'],
  xcreate_gc: ['XCreateGC', 'ptr(ptr, i32, i64, ptr)'],
  xmap_window: ['XMapWindow', 'i32(ptr, i32)'],
  xcreate_simple_window: ['XCreateSimpleWindow', 'i32(ptr, i32, i32, i32, i32, i32, i32, i64, i64)'],
  xselect_input: ['XSelectInput', 'i32(ptr, i32, i64)'],
  xcreate_image: ['XCreateImage', 'ptr(ptr, ptr, i32, i32, i32, ptr, i32, i32, i32, i32)'],
  xput_image: ['XPutImage', 'i32(ptr, i32, ptr, ptr, i32, i32, i32, i32, i32, i32)'],
  xintern_atom: ['XInternAtom', 'i32(ptr, str, i32)'],
  xchange_property: ['XChangeProperty', 'i32(ptr, i32, i32, i32, i32, i32, ptr, i32)'],
  xpending: ['XPending', 'i32(ptr)'],
  xnext_event: ['XNextEvent', 'i32(ptr, ptr)'],
  xflush: ['XFlush', 'i32(ptr)'],
})

const X11_XCB = Object.freeze({
  xget_xcb_connection: ['XGetXCBConnection', 'ptr(ptr)'],
})

const the_error = (error) => error
const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
const mm_of = (pixels) => Math.round((pixels * 25.4) / 96)
const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const bind = (lib, entries) =>
  Promise.all(Object.entries(entries).map(([key, [name, signature]]) =>
    lib.symbol(name, signature).then((symbol) => [key, (...args) => symbol.call(...args)])))

const open_libraries = async () => {
  const xcb_lib = await dlopen('libxcb.so.1')
  const x11_lib = await dlopen('libX11.so.6')
  const xclib = await dlopen('libX11-xcb.so.1')
  const [xcb, x11, xcbl] = await Promise.all([bind(xcb_lib, XCB), bind(x11_lib, X11), bind(xclib, X11_XCB)])
  return {
    xcb_lib, x11_lib, xclib,
    xcb: Object.fromEntries(xcb), x11: Object.fromEntries(x11), xcbl: Object.fromEntries(xcbl),
  }
}

const read_setup = async (shim, setup_ptr) => {
  const head = await read_bytes(setup_ptr, 40)
  const length = view_of(head).getUint16(6, true) * 4
  const bytes = await read_bytes(setup_ptr, length)
  const view = view_of(bytes)
  const screen = 40 + ((view.getUint16(24, true) + 3) & ~3) + view.getUint8(29) * 8
  return {
    root: view.getUint32(screen, true),
    black: view.getUint32(screen + 12, true),
    hostWidth: view.getUint16(screen + 20, true),
    hostHeight: view.getUint16(screen + 22, true),
    rootDepth: view.getUint8(screen + 38),
    minKeycode: view.getUint8(34),
  }
}

const connect = async () => {
  const libs = await open_libraries()
  const shim = await load_shim()
  const display = await libs.x11.xopen_display(NULL)
  if (!isPointer(display) || pointerHandle(display) === 0) {
    throw new Error('dominux: cannot open the host X display (DISPLAY)')
  }
  const conn = await libs.xcbl.xget_xcb_connection(display)
  const setup = await read_setup(shim, await libs.xcb.xcb_get_setup(conn))
  const fd = await libs.xcb.xcb_get_file_descriptor(conn)
  return { ...libs, shim, display, conn, setup, fd }
}

const intern_atom = async (ctx, name) => ctx.x11.xintern_atom(ctx.display, name, 0)

const create_window = async (ctx, width, height) => {
  const { root, black } = ctx.setup
  const window = await ctx.x11.xcreate_simple_window(
    ctx.display, root, 0, 0, width, height, 0, BigInt(black), BigInt(black))
  await ctx.x11.xselect_input(ctx.display, window, BigInt(EVENT_MASK))
  const gc = await ctx.x11.xcreate_gc(ctx.display, window, 0, NULL)
  if (!isPointer(gc) || pointerHandle(gc) === 0) throw new Error('dominux: XCreateGC failed')
  const visual = await ctx.x11.xdefault_visual(ctx.display, 0)
  return { window, gc, visual }
}

const set_name = async (ctx, window) => {
  const property = await intern_atom(ctx, '_NET_WM_NAME')
  const type = await intern_atom(ctx, 'UTF8_STRING')
  const text = new TextEncoder().encode('dominux')
  const data = await ctx.shim.alloc(text.length)
  await write_bytes(data, text)
  await ctx.x11.xchange_property(ctx.display, window, property, type, 8, PROP_MODE_REPLACE, data, text.length)
  return data
}

const dump_config = (width, height) => {
  const path = env('DOMINUX_DUMP_FRAME')
  if (path === null) return null
  const parsed = Number(env('DOMINUX_DUMP_EVERY') ?? DEFAULT_DUMP_EVERY)
  const every = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_DUMP_EVERY
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`)
  const bytes = new Uint8Array(header.length + width * height * 3)
  bytes.set(header)
  return { path, every, bytes, offset: header.length }
}

const apply_geometry = (state, width, height) => {
  if (state.screen !== undefined) {
    state.screen.width = width
    state.screen.height = height
  }
  const root = state.resources?.get(state.screen?.root)
  if (root !== undefined && root !== null) {
    root.width = width
    root.height = height
  }
}

export const open_nested = async (config, state) => {
  const ctx = await connect()
  ctx.width = config.width ?? Math.min(ctx.setup.hostWidth, 1280)
  ctx.height = config.height ?? Math.min(ctx.setup.hostHeight, 800)
  ctx.dump = dump_config(ctx.width, ctx.height)
  ctx.calls = 0
  ctx.signature = null
  ctx.first = true
  ctx.expose = false
  ctx.cursorAt = null
  const created = await create_window(ctx, ctx.width, ctx.height)
  ctx.window = created.window
  ctx.gc = created.gc
  const name = await set_name(ctx, ctx.window)
  ctx.name = name
  await ctx.x11.xmap_window(ctx.display, ctx.window)
  await ctx.x11.xflush(ctx.display)
  ctx.pixels = await ctx.shim.alloc(ctx.width * ctx.height * 4)
  ctx.event = await ctx.shim.alloc(XEVENT_BYTES)
  ctx.image = await ctx.x11.xcreate_image(ctx.display, created.visual, ctx.setup.rootDepth, ZPIXMAP, 0,
    ctx.pixels, ctx.width, ctx.height, BITMAP_PAD, ctx.width * 4)
  if (!isPointer(ctx.image) || pointerHandle(ctx.image) === 0) throw new Error('dominux: XCreateImage failed')
  apply_geometry(state, ctx.width, ctx.height)
  state.backend = { ...(state.backend ?? {}) }
  const renderer = install_software(state)
  if (renderer === null) throw new Error('dominux: the nested software renderer is unavailable')
  ctx.renderer = renderer
  ctx.scanoutImage = state.backend.scanoutImage
  const mmWidth = mm_of(ctx.width)
  const mmHeight = mm_of(ctx.height)
  const mode = { name: 'nested', clock: 0, hdisplay: ctx.width, vdisplay: ctx.height, vrefresh: 60, flags: 0 }
  const display = {
    width: ctx.width,
    height: ctx.height,
    mmWidth,
    mmHeight,
    outputs: [{
      name: 'nested-0', id: 0, crtc: 0, width: ctx.width, height: ctx.height, x: 0, y: 0,
      mmWidth, mmHeight, connected: true, primary: true, mode,
    }],
    poll_fds: [{ fd: ctx.fd, kind: 'nested' }],
    nested: true,
    drain: (target) => drain_events(ctx, target),
    present: (target) => present(ctx, target),
    flush_input: deliver_xi,
    close: () => close(ctx),
  }
  state.backend = {
    ...(state.backend ?? {}),
    display,
    renderer,
    scanoutImage: ctx.scanoutImage,
    headless: false,
    nested: true,
    presentScanout: null,
    cursorAt: null,
  }
  set_cursor(state, 'default')
  return display
}

const drain_events = async (ctx, state) => {
  const events = []
  const pending = await ctx.x11.xpending(ctx.display)
  for (let read = 0; read < Math.min(pending, EVENT_LIMIT); read++) {
    await ctx.x11.xnext_event(ctx.display, ctx.event)
    const bytes = await read_bytes(ctx.event, EVENT_BYTES)
    translate_event(ctx, state, bytes, events)
  }
  state.inputEvents = events
  return events
}

const translate_event = (ctx, state, bytes, events) => {
  const view = view_of(bytes)
  const type = view.getInt32(0, true)
  if (type === EXPOSE) {
    ctx.expose = true
    return
  }
  if (type === KEY_PRESS || type === KEY_RELEASE) return emit_key(ctx, state, view, events, type === KEY_PRESS)
  if (type === BUTTON_PRESS || type === BUTTON_RELEASE) return emit_button(state, view, events, type === BUTTON_PRESS)
  if (type === MOTION_NOTIFY) return emit_motion(state, view, events)
}

const emit_key = (ctx, state, view, events, pressed) => {
  const host = view.getUint32(KEYCODE_OFFSET, true)
  const keycode = clamp(host + KEYCODE_MIN - ctx.setup.minKeycode, KEYCODE_MIN, KEYCODE_MAX)
  state.time = time_of(view)
  key_event(state, keycode, pressed)
  events.push({ type: 'key', keycode, pressed, time: state.time })
}

const emit_button = (state, view, events, pressed) => {
  const number = view.getUint32(KEYCODE_OFFSET, true)
  state.time = time_of(view)
  button(state, number, pressed)
  events.push({ type: 'button', button: number, pressed, time: state.time })
}

const emit_motion = (state, view, events) => {
  const x = clamp(view.getInt32(COORD_OFFSET, true), 0, state.screen.width - 1)
  const y = clamp(view.getInt32(COORD_OFFSET + 4, true), 0, state.screen.height - 1)
  state.time = time_of(view)
  motion(state, x, y)
  events.push({ type: 'motion', x, y, time: state.time })
}

const time_of = (view) => Number(view.getBigUint64(TIME_OFFSET, true))

const pointer_moved = (ctx, state) => {
  const pointer = state.input?.pointer
  if (pointer === undefined) return false
  const x = Math.round(pointer.x)
  const y = Math.round(pointer.y)
  if (ctx.cursorAt !== null && ctx.cursorAt.x === x && ctx.cursorAt.y === y) return false
  ctx.cursorAt = { x, y }
  return true
}

const present = async (ctx, target) => {
  ctx.calls += 1
  const pending = take_pending(target)
  const moved = pointer_moved(ctx, target)
  const dump_due = ctx.dump !== null && ctx.calls % ctx.dump.every === 0
  const signature = scene_signature(target)
  const dirty = ctx.first === true || ctx.expose === true || pending.length > 0 ||
    moved || signature !== ctx.signature
  if (!dirty && !dump_due) return null
  if (dirty) {
    ctx.signature = signature
    ctx.first = false
    ctx.expose = false
    if (compose(target) !== true) return null
    const flushed = await Promise.resolve(ctx.renderer.flush({ wait: true })).catch(the_error)
    if (flushed instanceof Error) return flushed
  }
  const full = { x: 0, y: 0, width: ctx.width, height: ctx.height }
  const pixels = await Promise.resolve(ctx.renderer.readback(ctx.scanoutImage, full)).catch(the_error)
  if (pixels instanceof Error) return pixels
  if (dirty) {
    const blitted = await blit(ctx, pixels)
    if (blitted instanceof Error) return blitted
  }
  if (dump_due) await dump_frame(ctx, pixels)
  return null
}

const blit = async (ctx, pixels) => {
  await write_bytes(ctx.pixels, pixels)
  await ctx.x11.xput_image(ctx.display, ctx.window, ctx.gc, ctx.image, 0, 0, 0, 0, ctx.width, ctx.height)
  await ctx.x11.xflush(ctx.display)
  return null
}

const dump_frame = async (ctx, pixels) => {
  const out = ctx.dump.bytes
  let target = ctx.dump.offset
  for (let index = 0; index < pixels.length; index += 4) {
    out[target++] = pixels[index + 2]
    out[target++] = pixels[index + 1]
    out[target++] = pixels[index]
  }
  await writeFile(ctx.dump.path, out).catch(the_error)
}

const deliver_xi = (state) => {
  const events = state.inputEvents ?? []
  state.inputEvents = []
  if (typeof state.xiDeliver !== 'function') return
  for (const event of events) state.xiDeliver(event)
}

const close = async (ctx) => {
  await ctx.renderer.destroy().catch(the_error)
  await ctx.x11.xclose_display(ctx.display).catch(the_error)
  await ctx.shim.free(ctx.pixels).catch(the_error)
  await ctx.shim.free(ctx.event).catch(the_error)
  await ctx.shim.free(ctx.name).catch(the_error)
  await ctx.xcb_lib.close().catch(the_error)
  await ctx.x11_lib.close().catch(the_error)
  await ctx.xclib.close().catch(the_error)
}
