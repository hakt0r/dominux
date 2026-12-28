import { isPointer, pointerHandle } from 'rt:ffi'
import { writeFile } from 'rt:io'
import { install_software } from './vk/software.js'
import { compose } from './compositor.js'
import { set_cursor } from './cursor.js'
import { button, key as key_event, motion } from '../server/input.js'
import { take_pending } from 'rt:x11/server/damage.js'
import { scene_signature } from 'rt:x11/server/windows.js'
import { KEYCODE_MAX, KEYCODE_MIN } from 'rt:x11/server/keymap.js'
import { read_bytes, write_bytes } from './shim.js'
import { the_error } from '../async.js'
import {
  apply_geometry,
  BITMAP_PAD,
  clamp,
  configured_refresh,
  connect,
  create_window,
  dump_config,
  mm_of,
  query_host_refresh,
  refresh_host_cursor,
  set_name,
  view_of,
  ZPIXMAP,
} from './nested-host.js'
const EVENT_LIMIT = 64,
  EVENT_BYTES = 96,
  XEVENT_BYTES = 192,
  TIME_OFFSET = 56,
  COORD_OFFSET = 64,
  KEYCODE_OFFSET = 84,
  FALLBACK_REFRESH = 60
const NO_DEADLINE = Infinity, KEY_PRESS = 2, KEY_RELEASE = 3, BUTTON_PRESS = 4, BUTTON_RELEASE = 5, MOTION_NOTIFY = 6
const EXPOSE = 12
export const open_nested = async (config, state) => {
  const ctx = await connect()
  ctx.width = config.width ?? Math.min(ctx.setup.hostWidth, 1280)
  ctx.height = config.height ?? Math.min(ctx.setup.hostHeight, 800)
  ctx.dump = dump_config(ctx.width, ctx.height)
  const requested = configured_refresh(config), hostRate = requested === null ? await query_host_refresh(ctx) : null
  ctx.refresh = requested ?? hostRate ?? FALLBACK_REFRESH
  ctx.frameMs = 1000 / ctx.refresh
  ctx.nextFrameAt = 0
  ctx.calls = 0
  ctx.signature = null
  ctx.first = true
  ctx.expose = false
  ctx.cursorAt = null
  ctx.hostQueue = Promise.resolve()
  ctx.hostCursor = { cursor: 0 }
  const created = await create_window(ctx, ctx.width, ctx.height)
  ctx.window = created.window
  ctx.gc = created.gc
  const name = await set_name(ctx, ctx.window)
  ctx.name = name
  await ctx.x11.xmap_window(ctx.display, ctx.window)
  await ctx.x11.xflush(ctx.display)
  ctx.pixels = await ctx.shim.alloc(ctx.width * ctx.height * 4)
  ctx.event = await ctx.shim.alloc(XEVENT_BYTES)
  ctx.cursorValue = await ctx.shim.alloc(4)
  ctx.image = await ctx.x11.xcreate_image(
    ctx.display,
    created.visual,
    ctx.setup.rootDepth,
    ZPIXMAP,
    0,
    ctx.pixels,
    ctx.width,
    ctx.height,
    BITMAP_PAD,
    ctx.width * 4,
  )
  if (!isPointer(ctx.image) || pointerHandle(ctx.image) === 0) throw new Error('dominux: XCreateImage failed')
  apply_geometry(state, ctx.width, ctx.height)
  state.backend = { ...(state.backend ?? {}) }
  const renderer = install_software(state)
  if (renderer === null) throw new Error('dominux: the nested software renderer is unavailable')
  ctx.renderer = renderer
  ctx.scanoutImage = state.backend.scanoutImage
  const mmWidth = mm_of(ctx.width), mmHeight = mm_of(ctx.height)
  const mode = { name: 'nested', clock: 0, hdisplay: ctx.width, vdisplay: ctx.height, vrefresh: ctx.refresh, flags: 0 }
  const display = {
    width: ctx.width,
    height: ctx.height,
    mmWidth,
    mmHeight,
    outputs: [{
      name: 'nested-0',
      id: 0,
      crtc: 0,
      width: ctx.width,
      height: ctx.height,
      x: 0,
      y: 0,
      mmWidth,
      mmHeight,
      connected: true,
      primary: true,
      mode,
    }],
    poll_fds: [{ fd: ctx.fd, kind: 'nested' }],
    nested: true,
    drain: (target) => drain_events(ctx, target),
    present: (target) => present(ctx, target),
    poll_timeout: (target, now) => nested_timeout(ctx, target, now),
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
    cursorInHardware: false,
    cursorProxied: ctx.render !== null && ctx.setup.depths.has(32),
    set_cursor: () => refresh_host_cursor(ctx, state),
    hide_cursor: () => refresh_host_cursor(ctx, state),
    show_cursor: () => refresh_host_cursor(ctx, state),
  }
  set_cursor(state, 'default')
  return display
}
const drain_events = async (ctx, state) => {
  const pending = await ctx.x11.xpending(ctx.display)
  state.syncTick?.(state)
  for (let read = 0; read < Math.min(pending, EVENT_LIMIT); read++) {
    await ctx.x11.xnext_event(ctx.display, ctx.event)
    const bytes = await read_bytes(ctx.event, EVENT_BYTES)
    translate_event(ctx, state, bytes)
  }
}
const translate_event = (ctx, state, bytes) => {
  const view = view_of(bytes)
  const type = view.getInt32(0, true)
  if (type === EXPOSE) {
    ctx.expose = true
    return
  }
  if (type === KEY_PRESS || type === KEY_RELEASE) return emit_key(ctx, state, view, type === KEY_PRESS)
  if (type === BUTTON_PRESS || type === BUTTON_RELEASE) return emit_button(state, view, type === BUTTON_PRESS)
  if (type === MOTION_NOTIFY) return emit_motion(state, view)
}
const emit_key = (ctx, state, view, pressed) => {
  const host = view.getUint32(KEYCODE_OFFSET, true)
  const keycode = clamp(host + KEYCODE_MIN - ctx.setup.minKeycode, KEYCODE_MIN, KEYCODE_MAX)
  state.time = time_of(view)
  key_event(state, keycode, pressed)
}
const emit_button = (state, view, pressed) => {
  const number = view.getUint32(KEYCODE_OFFSET, true)
  state.time = time_of(view)
  button(state, number, pressed)
}
const emit_motion = (state, view) => {
  const x = clamp(view.getInt32(COORD_OFFSET, true), 0, state.screen.width - 1)
  const y = clamp(view.getInt32(COORD_OFFSET + 4, true), 0, state.screen.height - 1)
  state.time = time_of(view)
  motion(state, x, y)
}
const time_of = (view) => Number(view.getBigUint64(TIME_OFFSET, true))
const pointer_moved = (ctx, state) => {
  const pointer = state.input?.pointer
  if (pointer === undefined) return false
  const x = Math.round(pointer.x), y = Math.round(pointer.y)
  return ctx.cursorAt === null || ctx.cursorAt.x !== x || ctx.cursorAt.y !== y
}
const commit_pointer = (ctx, state) => {
  const pointer = state.input?.pointer
  if (pointer !== undefined) ctx.cursorAt = { x: Math.round(pointer.x), y: Math.round(pointer.y) }
}
const frame_state = (ctx, target) => {
  const pending = target.pendingDamage?.length ?? 0
  const moved = target.backend?.cursorProxied !== true && pointer_moved(ctx, target)
  const signature = scene_signature(target)
  const dirty = ctx.first === true || ctx.expose === true || pending > 0 || moved || signature !== ctx.signature
  return { dirty, signature }
}
const nested_timeout = (ctx, target, now) => {
  const sync = sync_wait(target, now)
  const { dirty } = frame_state(ctx, target)
  if (!dirty && ctx.dump === null) return Math.min(NO_DEADLINE, sync)
  return Math.min(Math.max(0, ctx.nextFrameAt - now), sync)
}
const sync_wait = (target, now) => {
  const deadline = target.syncDeadline
  return deadline === undefined ? NO_DEADLINE : Math.max(0, Math.floor(deadline - now))
}
const present = async (ctx, target) => {
  const { dirty, signature } = frame_state(ctx, target)
  const dump_due = ctx.dump !== null && (ctx.calls + 1) % ctx.dump.every === 0
  if (!dirty && !dump_due) return null
  const due = Date.now()
  if (due < ctx.nextFrameAt) return null
  if (dirty) {
    ctx.signature = signature
    ctx.first = false
    ctx.expose = false
    commit_pointer(ctx, target)
    take_pending(target)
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
  ctx.calls += 1
  const next = ctx.nextFrameAt + ctx.frameMs
  ctx.nextFrameAt = next > due ? next : due + ctx.frameMs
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
const close = async (ctx) => {
  await ctx.renderer.destroy().catch(the_error)
  if (ctx.hostCursor.cursor !== 0) await ctx.x11.xfree_cursor(ctx.display, ctx.hostCursor.cursor).catch(the_error)
  await ctx.x11.xclose_display(ctx.display).catch(the_error)
  await ctx.shim.free(ctx.pixels).catch(the_error)
  await ctx.shim.free(ctx.event).catch(the_error)
  await ctx.shim.free(ctx.cursorValue).catch(the_error)
  await ctx.shim.free(ctx.name).catch(the_error)
  await ctx.xcb_lib.close().catch(the_error)
  await ctx.x11_lib.close().catch(the_error)
  await ctx.xclib.close().catch(the_error)
  if (ctx.xrender_lib !== null) await ctx.xrender_lib.close().catch(the_error)
}
