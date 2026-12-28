import { dlopen, isPointer, pointerHandle } from 'rt:ffi'
import { env } from 'rt:io'
import { premultiplied_pixels } from './cursor.js'
import { load_shim, NULL, read_bytes, write_bytes } from './shim.js'
import { the_error } from '../async.js'
export const PROP_MODE_REPLACE = 0, ZPIXMAP = 2, BITMAP_PAD = 32, DEFAULT_DUMP_EVERY = 30
const EVENT_MASK = 0x00000001 | 0x00000002 | 0x00000004 | 0x00000008 | 0x00000040 | 0x00008000 | 0x00020000
const CURSOR_ATTRIBUTE = 16384, ARGB32 = 0, TRANSPARENT = new Uint8Array(4)
const XCB = Object.freeze({
  xcb_get_setup: ['xcb_get_setup', 'ptr(ptr)'],
  xcb_get_file_descriptor: ['xcb_get_file_descriptor', 'i32(ptr)'],
  xcb_flush: ['xcb_flush', 'i32(ptr)'],
  xcb_change_window_attributes: ['xcb_change_window_attributes', 'i32(ptr, i32, i32, ptr)'],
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
  xdestroy_image: ['XDestroyImage', 'i32(ptr)'],
  xcreate_pixmap: ['XCreatePixmap', 'i32(ptr, i32, i32, i32, i32)'],
  xfree_pixmap: ['XFreePixmap', 'i32(ptr, i32)'],
  xfree_gc: ['XFreeGC', 'i32(ptr, ptr)'],
  xfree_cursor: ['XFreeCursor', 'i32(ptr, i32)'],
  xput_image: ['XPutImage', 'i32(ptr, i32, ptr, ptr, i32, i32, i32, i32, i32, i32)'],
  xintern_atom: ['XInternAtom', 'i32(ptr, str, i32)'],
  xchange_property: ['XChangeProperty', 'i32(ptr, i32, i32, i32, i32, i32, ptr, i32)'],
  xpending: ['XPending', 'i32(ptr)'],
  xnext_event: ['XNextEvent', 'i32(ptr, ptr)'],
  xflush: ['XFlush', 'i32(ptr)'],
})
const X11_XCB = Object.freeze({ xget_xcb_connection: ['XGetXCBConnection', 'ptr(ptr)'] })
const XRANDR = Object.freeze({
  get_screen_info: ['XRRGetScreenInfo', 'ptr(ptr, i64)'],
  current_rate: ['XRRConfigCurrentRate', 'i16(ptr)'],
  free_screen_config: ['XRRFreeScreenConfigInfo', 'void(ptr)'],
})
const RENDER = Object.freeze({
  find_format: ['XRenderFindStandardFormat', 'ptr(ptr, i32)'],
  create_picture: ['XRenderCreatePicture', 'i32(ptr, i32, ptr, i64, ptr)'],
  create_cursor: ['XRenderCreateCursor', 'i32(ptr, i32, i32, i32)'],
  free_picture: ['XRenderFreePicture', 'void(ptr, i32)'],
})
export const clamp = (value, low, high) => Math.max(low, Math.min(high, value))
export const mm_of = (pixels) => Math.round((pixels * 25.4) / 96)
export const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const bind = (lib, entries) =>
  Promise.all(
    Object.entries(entries).map(([key, [name, signature]]) =>
      lib.symbol(name, signature).then((symbol) => [key, (...args) => symbol.call(...args)])
    ),
  )
const open_render = async () => {
  const lib = await dlopen('libXrender.so.1').catch(the_error)
  if (lib instanceof Error) return { lib: null, render: null }
  const entries = await bind(lib, RENDER).catch(the_error)
  return entries instanceof Error ? { lib, render: null } : { lib, render: Object.fromEntries(entries) }
}
const open_libraries = async () => {
  const xcb_lib = await dlopen('libxcb.so.1')
  const x11_lib = await dlopen('libX11.so.6'), xclib = await dlopen('libX11-xcb.so.1')
  const [xcb, x11, xcbl, render] = await Promise.all([
    bind(xcb_lib, XCB),
    bind(x11_lib, X11),
    bind(xclib, X11_XCB),
    open_render(),
  ])
  return {
    xcb_lib,
    x11_lib,
    xclib,
    xrender_lib: render.lib,
    render: render.render,
    xcb: Object.fromEntries(xcb),
    x11: Object.fromEntries(x11),
    xcbl: Object.fromEntries(xcbl),
  }
}
const read_setup = async (shim, setup_ptr) => {
  const head = await read_bytes(setup_ptr, 40)
  const length = view_of(head).getUint16(6, true) * 4, bytes = await read_bytes(setup_ptr, length)
  const view = view_of(bytes), screen = 40 + ((view.getUint16(24, true) + 3) & ~3) + view.getUint8(29) * 8
  const depths = new Set()
  let offset = screen + 40
  for (let index = 0; index < view.getUint8(screen + 39) && offset + 8 <= bytes.length; index++) {
    depths.add(view.getUint8(offset))
    offset += 8 + view.getUint16(offset + 2, true) * 24
  }
  return {
    root: view.getUint32(screen, true),
    black: view.getUint32(screen + 12, true),
    hostWidth: view.getUint16(screen + 20, true),
    hostHeight: view.getUint16(screen + 22, true),
    rootDepth: view.getUint8(screen + 38),
    minKeycode: view.getUint8(34),
    depths,
  }
}
export const connect = async () => {
  const libs = await open_libraries()
  const shim = await load_shim(), display = await libs.x11.xopen_display(NULL)
  if (!isPointer(display) || pointerHandle(display) === 0) {
    throw new Error('dominux: cannot open the host X display (DISPLAY)')
  }
  const conn = await libs.xcbl.xget_xcb_connection(display)
  const setup = await read_setup(shim, await libs.xcb.xcb_get_setup(conn))
  const fd = await libs.xcb.xcb_get_file_descriptor(conn)
  return { ...libs, shim, display, conn, setup, fd }
}
export const query_host_refresh = async (ctx) => {
  const lib = await dlopen('libXrandr.so.2').catch(the_error)
  if (lib instanceof Error) return null
  const bound = await bind(lib, XRANDR).catch(the_error)
  if (bound instanceof Error) {
    await lib.close().catch(the_error)
    return null
  }
  const xrandr = Object.fromEntries(bound), config = await xrandr.get_screen_info(ctx.display, BigInt(ctx.setup.root))
  if (!isPointer(config) || pointerHandle(config) === 0) {
    await lib.close().catch(the_error)
    return null
  }
  const rate = Number(await xrandr.current_rate(config))
  await xrandr.free_screen_config(config)
  await lib.close().catch(the_error)
  return rate > 0 ? rate : null
}
export const configured_refresh = (
  config,
) => (Number.isInteger(config.refresh) && config.refresh > 0 ? config.refresh : null)
const intern_atom = async (ctx, name) => ctx.x11.xintern_atom(ctx.display, name, 0)
export const create_window = async (ctx, width, height) => {
  const { root, black } = ctx.setup
  const window = await ctx.x11.xcreate_simple_window(
    ctx.display,
    root,
    0,
    0,
    width,
    height,
    0,
    BigInt(black),
    BigInt(black),
  )
  await ctx.x11.xselect_input(ctx.display, window, BigInt(EVENT_MASK))
  const gc = await ctx.x11.xcreate_gc(ctx.display, window, 0, NULL)
  if (!isPointer(gc) || pointerHandle(gc) === 0) throw new Error('dominux: XCreateGC failed')
  const visual = await ctx.x11.xdefault_visual(ctx.display, 0)
  return { window, gc, visual }
}
const write_u32 = (value) => new Uint8Array(new Uint32Array([value >>> 0]).buffer)
const cursor_request = (state) => {
  if (state.cursorVisible === false) {
    return { pixels: TRANSPARENT, width: 1, height: 1, hotspotX: 0, hotspotY: 0, hidden: true }
  }
  const pixels = premultiplied_pixels(state.cursorPixels ?? null), width = state.cursor?.width ?? 0
  const height = state.cursor?.height ?? 0
  if (pixels === null || !(width > 0) || !(height > 0)) return null
  const hotspotX = state.cursor?.hotspotX ?? 0, hotspotY = state.cursor?.hotspotY ?? 0
  return { pixels, width, height, hotspotX, hotspotY, hidden: false }
}
const same_cursor = (host, request) =>
  host.pixels === request.pixels && host.width === request.width && host.height === request.height &&
  host.hotspotX === request.hotspotX && host.hotspotY === request.hotspotY && host.hidden === request.hidden
const create_pixmap_cursor = async (ctx, request) => {
  const { pixels, width, height } = request
  if (ctx.render === null) return new Error('libXrender is unavailable')
  const xhot = clamp(Math.round(request.hotspotX), 0, width - 1)
  const yhot = clamp(Math.round(request.hotspotY), 0, height - 1)
  const pixmap = await ctx.x11.xcreate_pixmap(ctx.display, ctx.window, width, height, 32)
  const gc = await ctx.x11.xcreate_gc(ctx.display, pixmap, 0, NULL), data = await ctx.shim.alloc(pixels.length)
  await write_bytes(data, pixels)
  const image = await ctx.x11.xcreate_image(
    ctx.display,
    NULL,
    32,
    ZPIXMAP,
    0,
    data,
    width,
    height,
    BITMAP_PAD,
    width * 4,
  )
  if (pixmap === 0 || !isPointer(gc) || pointerHandle(gc) === 0 || !isPointer(image)) {
    await ctx.shim.free(data)
    await ctx.x11.xfree_pixmap(ctx.display, pixmap)
    return new Error('the host rejected a depth-32 cursor pixmap')
  }
  await ctx.x11.xput_image(ctx.display, pixmap, gc, image, 0, 0, 0, 0, width, height)
  await ctx.x11.xdestroy_image(image)
  await ctx.x11.xfree_gc(ctx.display, gc)
  const format = await ctx.render.find_format(ctx.display, ARGB32)
  if (!isPointer(format) || pointerHandle(format) === 0) return new Error('the host has no ARGB32 render format')
  const picture = await ctx.render.create_picture(ctx.display, pixmap, format, 0n, NULL)
  const cursor = await ctx.render.create_cursor(ctx.display, picture, xhot, yhot)
  await ctx.render.free_picture(ctx.display, picture)
  await ctx.x11.xfree_pixmap(ctx.display, pixmap)
  return cursor
}
const host_cursor_failed = (ctx, state, error) => {
  ctx.hostCursor.failed = true
  state.backend.cursorProxied = false
  state.cursorVisible = true
  console.debug(`dominux: host cursor unavailable, compositing the pointer: ${error.message}`)
}
const apply_host_cursor = async (ctx, state, request) => {
  const cursor = await create_pixmap_cursor(ctx, request)
  if (cursor instanceof Error) return host_cursor_failed(ctx, state, cursor)
  if (cursor === 0) return host_cursor_failed(ctx, state, new Error('XRenderCreateCursor failed'))
  await write_bytes(ctx.cursorValue, write_u32(cursor))
  await ctx.xcb.xcb_change_window_attributes(ctx.conn, ctx.window, CURSOR_ATTRIBUTE, ctx.cursorValue)
  await ctx.xcb.xcb_flush(ctx.conn)
  await ctx.x11.xflush(ctx.display)
  if (ctx.hostCursor.cursor !== 0) await ctx.x11.xfree_cursor(ctx.display, ctx.hostCursor.cursor).catch(the_error)
  Object.assign(ctx.hostCursor, request, { cursor })
}
export const refresh_host_cursor = (ctx, state) => {
  const host = ctx.hostCursor
  if (host.failed || state.backend.cursorProxied !== true) return
  const request = cursor_request(state)
  if (request === null) return host_cursor_failed(ctx, state, new Error('the cursor has no pixels'))
  if (same_cursor(host, request)) return
  ctx.hostQueue = ctx.hostQueue
    .then(() => apply_host_cursor(ctx, state, request)).catch((error) => host_cursor_failed(ctx, state, error))
}
export const set_name = async (ctx, window) => {
  const property = await intern_atom(ctx, '_NET_WM_NAME')
  const type = await intern_atom(ctx, 'UTF8_STRING'), text = new TextEncoder().encode('dominux')
  const data = await ctx.shim.alloc(text.length)
  await write_bytes(data, text)
  await ctx.x11.xchange_property(ctx.display, window, property, type, 8, PROP_MODE_REPLACE, data, text.length)
  return data
}
export const dump_config = (width, height) => {
  const path = env('DOMINUX_DUMP_FRAME')
  if (path === null) return null
  const parsed = Number(env('DOMINUX_DUMP_EVERY') ?? DEFAULT_DUMP_EVERY)
  const every = Number.isInteger(parsed) && parsed > 0 ? parsed : DEFAULT_DUMP_EVERY
  const header = new TextEncoder().encode(`P6\n${width} ${height}\n255\n`)
  const bytes = new Uint8Array(header.length + width * height * 3)
  bytes.set(header)
  return { path, every, bytes, offset: header.length }
}
export const apply_geometry = (state, width, height) => {
  if (state.screen !== undefined) {
    state.screen.width = width
    state.screen.height = height
  }
  const root = state.resources?.get(state.screen?.root)
  if (root != null) {
    root.width = width
    root.height = height
  }
}
