// cursor — built-in shapes plus BGRA cursor images sourced from pixmaps.

import { ARROW_WIDTH, ARROW_HEIGHT, arrow_bytes } from './cursor-art.js'
import { renderer_of } from '../server/render_ops.js'
import { drawable_image, image_for_pixmap } from '../server/drawables.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import {
  create_dumb,
  cursor_ioctl,
  cursor_ioctl_legacy,
  gem_close,
  DRM_MODE_CURSOR_FLAGS,
} from './drm.js'
import { load_shim } from './shim.js'
import { trace } from '../server/trace.js'

export const CURSOR_WIDTH = 24
export const CURSOR_HEIGHT = 24
const CURSOR_MIN = 64
const FULL = 0xff
const the_error = (error) => error

// i9xx-class Intel hardware only accepts square, power-of-two cursors (64, 128,
// 256) even though DRM_CAP_CURSOR_WIDTH/HEIGHT advertise 256. The kernel builds
// the cursor framebuffer itself from the GEM handle, so the dumb buffer pitch
// must also be exactly size * 4.
export const cursor_plane_size = (width, height, maxWidth = CURSOR_MIN, maxHeight = CURSOR_MIN) => {
  const limit = Math.min(maxWidth, maxHeight)
  if (!(width > 0) || !(height > 0) || limit < CURSOR_MIN) return 0
  let size = CURSOR_MIN
  while (size < width || size < height) size *= 2
  return size <= limit ? size : 0
}

const spans = (rows) => {
  const bitmap = new Uint32Array(CURSOR_HEIGHT)
  rows.forEach((row, y) => {
    for (const [start, end] of row) {
      for (let x = start; x <= end && x < CURSOR_WIDTH; x++) bitmap[y] |= 1 << x
    }
  })
  return bitmap
}


const text_rows = () => {
  const rows = []
  for (let y = 0; y < 3; y++) rows.push([[9, 14]])
  for (let y = 3; y < 21; y++) rows.push([[11, 12]])
  for (let y = 21; y < CURSOR_HEIGHT; y++) rows.push([[9, 14]])
  return rows
}

const wait_rows = () => {
  const rows = []
  for (let y = 0; y < CURSOR_HEIGHT; y++) {
    const depth = y < 12 ? y : 23 - y
    const grow = Math.floor((depth * 5) / 11)
    rows.push([[4 + grow, 19 - grow]])
  }
  return rows
}

const crosshair_rows = () => {
  const rows = []
  for (let y = 0; y < CURSOR_HEIGHT; y++) {
    rows.push(y === 11 || y === 12 ? [[0, CURSOR_WIDTH - 1]] : [[11, 12]])
  }
  return rows
}


// The bundled sprite points north-east: (24, 1) is its tip, so that pixel must
// sit on the pointer.
const ARROW = Object.freeze({ width: ARROW_WIDTH, height: ARROW_HEIGHT, hotspotX: 24, hotspotY: 1, bytes: arrow_bytes() })
const BITMAP_SHAPE = (bitmap, hotspotX, hotspotY) => Object.freeze({ width: CURSOR_WIDTH, height: CURSOR_HEIGHT, hotspotX, hotspotY, bitmap })

const BITMAPS = Object.freeze({
  default: ARROW,
  left_ptr: ARROW,
  text: BITMAP_SHAPE(spans(text_rows()), 11, 12),
  wait: BITMAP_SHAPE(spans(wait_rows()), 11, 11),
  crosshair: BITMAP_SHAPE(spans(crosshair_rows()), 11, 11),
})

export const cursor_names = () => Object.keys(BITMAPS)

const PREMULTIPLIED = new WeakMap()
const premultiply = (value, alpha) => Math.round((value * alpha) / FULL)

const write_premultiplied = (out, bytes, offset) => {
  const alpha = bytes[offset + 3]
  out[offset] = premultiply(bytes[offset], alpha)
  out[offset + 1] = premultiply(bytes[offset + 1], alpha)
  out[offset + 2] = premultiply(bytes[offset + 2], alpha)
  out[offset + 3] = alpha
}

export const premultiplied_pixels = (bytes) => {
  if (bytes === null || bytes === undefined) return null
  const cached = PREMULTIPLIED.get(bytes)
  if (cached !== undefined) return cached
  const out = new Uint8Array(bytes.length)
  for (let offset = 0; offset < bytes.length; offset += 4) write_premultiplied(out, bytes, offset)
  PREMULTIPLIED.set(bytes, out)
  return out
}

const upload_cursor = (state, bytes, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const image = renderer.image(width, height)
  if (image === null || image === undefined || image instanceof Error) return null
  Promise.resolve(renderer.upload(image, {
    x: 0, y: 0, width, height, stride: width * 4, bytes: premultiplied_pixels(bytes),
  })).catch(the_error)
  return image
}

const BITMAP_BYTES = new WeakMap()
const CORE_SHADE = 0xff
const RIM_SHADE = 0x00

const inked = (bitmap, x, y, width, height) =>
  x >= 0 && y >= 0 && x < width && y < height && (bitmap[y] & (1 << x)) !== 0

const beside_ink = (bitmap, x, y, width, height) =>
  inked(bitmap, x - 1, y, width, height) || inked(bitmap, x + 1, y, width, height) ||
  inked(bitmap, x, y - 1, width, height) || inked(bitmap, x, y + 1, width, height)

// A one-colour sprite disappears whenever the pointer sits on a background of
// that colour: the I-beam was opaque black, so it vanished on a dark terminal.
// The lit pixels keep a white core and gain a black rim, which stays legible on
// any backdrop the cursor plane can be over.
const bitmap_bytes = (bitmap, width, height) => {
  const cached = BITMAP_BYTES.get(bitmap)
  if (cached !== undefined) return cached
  const bytes = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const core = inked(bitmap, x, y, width, height)
      if (!core && !beside_ink(bitmap, x, y, width, height)) continue
      const at = (y * width + x) * 4
      bytes[at] = core ? CORE_SHADE : RIM_SHADE
      bytes[at + 1] = bytes[at]
      bytes[at + 2] = bytes[at]
      bytes[at + 3] = FULL
    }
  }
  BITMAP_BYTES.set(bitmap, bytes)
  return bytes
}

const upload = (state) => {
  if (state.backend !== null && typeof state.backend?.set_cursor === 'function') state.backend.set_cursor(state.cursor)
}

const remember_builtin = (state, shape) => {
  const bytes = shape.bytes ?? bitmap_bytes(shape.bitmap, shape.width, shape.height)
  state.cursorImage = upload_cursor(state, bytes, shape.width, shape.height)
  state.cursorPixels = bytes
  state.cursorMask = null
  state.cursorHot = { x: shape.hotspotX, y: shape.hotspotY }
  trace('cursor/builtin', () => ({ arrow: shape === ARROW, width: shape.width, height: shape.height }))
}

export const set_cursor = (state, name = 'default') => {
  const known = BITMAPS[name] ?? BITMAPS.default
  state.cursor = {
    name: BITMAPS[name] === undefined ? 'default' : name,
    width: known.width,
    height: known.height,
    hotspotX: known.hotspotX,
    hotspotY: known.hotspotY,
  }
  state.cursorVisible = state.cursorHidden !== true
  remember_builtin(state, known)
  upload(state)
  return state.cursor
}

export const hide_cursor = (state) => {
  state.cursorHidden = true
  state.cursorVisible = false
  if (typeof state.backend?.hide_cursor === 'function') state.backend.hide_cursor()
}

export const show_cursor = (state) => {
  state.cursorHidden = false
  state.cursorVisible = true
  if (state.cursor === undefined || state.cursor === null) set_cursor(state, 'default')
  else upload(state)
  return state.cursor
}

const record_of = (state, value) => {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') return state.resources.get(value) ?? null
  if (value.type === 'picture') return state.resources.get(value.drawable) ?? null
  return value
}

const image_of = (state, record) => {
  if (record === null) return Promise.resolve(null)
  if (record.type === 'pixmap') return Promise.resolve(image_for_pixmap(state, record)).catch(the_error)
  return Promise.resolve(drawable_image(state, record))
}

const read_pixels = async (state, image, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null || image === null) return null
  const pixels = await Promise.resolve(renderer.readback(image, { x: 0, y: 0, width, height })).catch(the_error)
  return pixels instanceof Error ? null : pixels
}

const byte = (value) => Math.max(0, Math.min(FULL, Math.round((value ?? 0) / 0x101)))

const rgb = (color) => ({ r: byte(color?.red), g: byte(color?.green), b: byte(color?.blue) })

const lit = (pixels, offset) => pixels !== null && (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0

const ink_rows = (bytes) => {
  let ink = 0
  for (let index = 3; index < bytes.length; index += 4) if (bytes[index] !== 0) ink++
  return ink
}

// XRender ARGB32 pixmaps are premultiplied while state.cursorPixels stays
// straight BGRA for XFixes: straighten the source here and let upload_cursor
// premultiply for the renderer's over blend and the DRM cursor plane.
const unpremultiply = (value, alpha) => Math.min(FULL, Math.round((value * FULL) / alpha))

const straight_pixel = (source, offset) => {
  const alpha = source[offset + 3]
  return alpha === 0 ? null : {
    b: unpremultiply(source[offset], alpha),
    g: unpremultiply(source[offset + 1], alpha),
    r: unpremultiply(source[offset + 2], alpha),
    a: alpha,
  }
}

// Depth 32 (and alpha-less depth >= 24) keeps its own coverage and colour.
// A depth-32 mask narrows that coverage, exactly like a 1-bit mask does.
const alpha_cursor_bytes = (source, mask, width, height) => {
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    if (mask !== null && !lit(mask, offset)) continue
    const pixel = straight_pixel(source, offset)
    if (pixel === null) continue
    bytes[offset] = pixel.b
    bytes[offset + 1] = pixel.g
    bytes[offset + 2] = pixel.r
    bytes[offset + 3] = pixel.a
  }
  return bytes
}

// Depth 1/8 (and depth-24 colour pixmaps) resolve through a 1-bit mask to the
// requested fore/back colours, which is the X cursor semantics these clients
// expect.
const masked_cursor_bytes = (source, mask, width, height, fore, back, full_color) => {
  const bytes = new Uint8Array(width * height * 4)
  const foreground = rgb(fore)
  const background = rgb(back)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    const covered = mask === null ? (source === null || lit(source, offset) || source[offset + 3] > 0) : lit(mask, offset)
    if (!covered) continue
    const shape = lit(source, offset) ? foreground : background
    const color = full_color && source !== null ? { r: source[offset + 2], g: source[offset + 1], b: source[offset] } : shape
    bytes[offset] = color.b
    bytes[offset + 1] = color.g
    bytes[offset + 2] = color.r
    bytes[offset + 3] = FULL
  }
  return bytes
}

const cursor_bytes = (source, mask, width, height, fore, back, depth) =>
  (mask === null ? depth >= 24 : depth >= 32)
    ? alpha_cursor_bytes(source, mask, width, height)
    : masked_cursor_bytes(source, mask, width, height, fore, back, depth >= 24)

export const cursor_from_pixmaps = async (state, source, mask, fore, back, xhot = 0, yhot = 0) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const source_record = record_of(state, source)
  const mask_record = mask === 0 || mask === null || mask === undefined ? null : record_of(state, mask)
  const width = source_record?.width > 0 ? source_record.width : (mask_record?.width > 0 ? mask_record.width : CURSOR_WIDTH)
  const height = source_record?.height > 0 ? source_record.height : (mask_record?.height > 0 ? mask_record.height : CURSOR_HEIGHT)
  const source_pixels = await read_pixels(state, await image_of(state, source_record), width, height)
  const mask_pixels = mask_record === null ? null : await read_pixels(state, await image_of(state, mask_record), width, height)
  const bytes = cursor_bytes(source_pixels, mask_pixels, width, height, fore, back, source_record?.depth ?? 0)
  const image = upload_cursor(state, bytes, width, height)
  trace('cursor/pixmaps', () => ({
    width, height, source: source_record?.id ?? 0, mask: mask_record?.id ?? 0,
    sourceDepth: source_record?.depth ?? 0, ink: ink_rows(bytes),
  }))
  state.cursorImage = image
  state.cursorPixels = bytes
  state.cursorMask = null
  state.cursorHot = { x: xhot, y: yhot }
  state.cursor = { ...(state.cursor ?? {}), width, height, hotspotX: xhot, hotspotY: yhot }
  upload(state)
  return image
}

const cursor_size = (state) => ({
  width: state.cursor?.width ?? CURSOR_WIDTH,
  height: state.cursor?.height ?? CURSOR_HEIGHT,
})

const hardware_state = (state) => {
  const backend = state.backend
  const cursor = backend?.cursorState
  if (backend === null || backend === undefined || cursor === null || cursor === undefined) return null
  if (cursor.failed === true || backend.modeSet !== true) return null
  return cursor
}

const store_pixels = async (shim, dumb, pixels, width, height, bufferSize) => {
  const row = width * 4
  const padded = new Uint8Array(dumb.pitch * bufferSize)
  for (let y = 0; y < height; y++) padded.set(pixels.subarray(y * row, (y + 1) * row), y * dumb.pitch)
  await shim.write_bytes(dumb.mapPtr, padded)
}

const load_image = async (state, cursor) => {
  const { width, height } = cursor_size(state)
  const bufferSize = cursor_plane_size(width, height, cursor.maxWidth, cursor.maxHeight)
  if (bufferSize === 0) {
    const limit = `${cursor.maxWidth}x${cursor.maxHeight}`
    return new Error(`dominux: cursor ${width}x${height} does not fit the ${limit} plane`)
  }
  const unchanged = cursor.image === state.cursorImage && cursor.width === width && cursor.height === height &&
    cursor.bufferSize === bufferSize && cursor.handle !== 0
  if (unchanged) return null
  const pixels = await read_pixels(state, state.cursorImage, width, height)
  if (pixels === null) return new Error('dominux: cursor image has no readable pixels')
  let ink = 0
  let light = 0
  for (let index = 3; index < pixels.length; index += 4) {
    if (pixels[index] === 0) continue
    ink++
    if (pixels[index - 3] > 0x80) light++
  }
  trace('cursor/load', () => ({ width, height, bufferSize, ink, light }))
  const backend = state.backend
  const shim = await load_shim()
  const dumb = await create_dumb(backend.drmFd, bufferSize, bufferSize, 32)
  if (dumb.pitch !== bufferSize * 4) {
    await gem_close(backend.drmFd, dumb.handle).catch(the_error)
    return new Error(`dominux: cursor pitch ${dumb.pitch} is not ${bufferSize * 4}`)
  }
  await store_pixels(shim, dumb, pixels, width, height, bufferSize)
  const previous = cursor.handle
  cursor.image = state.cursorImage
  cursor.width = width
  cursor.height = height
  cursor.bufferSize = bufferSize
  cursor.handle = dumb.handle
  if (previous > 0 && previous !== dumb.handle) await gem_close(backend.drmFd, previous).catch(the_error)
  cursor.reload = true
  cursor.enabled = false
  return null
}

const cursor_position = (state) => ({
  x: Math.round(state.input?.pointer?.x ?? 0) - (state.cursor?.hotspotX ?? 0),
  y: Math.round(state.input?.pointer?.y ?? 0) - (state.cursor?.hotspotY ?? 0),
})

const cursor_failed = (state, error) => {
  const backend = state.backend
  const cursor = backend?.cursorState
  if (cursor !== null && cursor !== undefined) {
    cursor.failed = true
    cursor.enabled = false
  }
  if (backend !== null && backend !== undefined) {
    backend.cursorInHardware = false
    backend.cursorAt = null
    const off = {
      flags: DRM_MODE_CURSOR_FLAGS.BO, crtcId: backend.kms?.crtcId,
      x: 0, y: 0, width: 0, height: 0, handle: 0, hotX: 0, hotY: 0,
    }
    cursor_ioctl(backend.drmFd, off).catch(the_error)
  }
  state.cursorVisible = true
  mark_damage(state, state.screen.root, 0, 0, state.screen.width, state.screen.height)
  console.error(`dominux: hardware cursor disabled: ${error.message}`)
  return null
}

const apply_cursor = async (state, cursor, request) => {
  const fd = state.backend.drmFd
  if (cursor.legacy === true) return cursor_ioctl_legacy(fd, request).catch(the_error)
  const modern = await cursor_ioctl(fd, request).catch(the_error)
  if (!(modern instanceof Error)) return modern
  const legacy = await cursor_ioctl_legacy(fd, request).catch(the_error)
  if (legacy instanceof Error) return modern
  cursor.legacy = true
  if (cursor.legacyLogged !== true) {
    cursor.legacyLogged = true
    console.error(`dominux: CURSOR2 rejected (${modern.message}); falling back to CURSOR`)
  }
  return legacy
}

const send_cursor = async (state, cursor, reload, position) => {
  const flags = reload ? DRM_MODE_CURSOR_FLAGS.BO | DRM_MODE_CURSOR_FLAGS.MOVE : DRM_MODE_CURSOR_FLAGS.MOVE
  const applied = await apply_cursor(state, cursor, {
    flags,
    crtcId: state.backend.kms.crtcId,
    x: position.x,
    y: position.y,
    width: reload ? cursor.bufferSize : 0,
    height: reload ? cursor.bufferSize : 0,
    handle: reload ? cursor.handle : 0,
    hotX: state.cursor?.hotspotX ?? 0,
    hotY: state.cursor?.hotspotY ?? 0,
  })
  if (applied instanceof Error) return applied
  cursor.x = position.x
  cursor.y = position.y
  cursor.enabled = true
  cursor.reload = false
  state.cursorVisible = false
  if (reload !== true && cursor.moved !== true) cursor.moved = true
  if (cursor.reported !== true) {
    cursor.reported = true
    console.log(`dominux: hardware cursor on plane ${cursor.plane.id}${cursor.legacy === true ? ' (legacy CURSOR)' : ''}`)
  }
  return null
}

export const sync_cursor = async (state) => {
  const cursor = hardware_state(state)
  if (cursor === null) return
  if (state.cursorHidden === true) {
    await hide_hardware_cursor(state)
    return
  }
  const loaded = await load_image(state, cursor).catch(the_error)
  if (loaded instanceof Error) return cursor_failed(state, loaded)
  const position = cursor_position(state)
  const reload = cursor.reload === true || cursor.enabled !== true
  trace('cursor/sync', () => ({ reload, enabled: cursor.enabled, x: position.x, y: position.y }))
  if (reload === false && cursor.x === position.x && cursor.y === position.y) return
  const applied = await send_cursor(state, cursor, reload, position)
  if (applied instanceof Error) cursor_failed(state, applied)
}

export const hide_hardware_cursor = async (state) => {
  const cursor = hardware_state(state)
  if (cursor === null || cursor.enabled !== true) return
  const position = cursor_position(state)
  const applied = await apply_cursor(state, cursor, {
    flags: DRM_MODE_CURSOR_FLAGS.BO,
    crtcId: state.backend.kms.crtcId,
    x: position.x,
    y: position.y,
    width: 0,
    height: 0,
    handle: 0,
    hotX: 0,
    hotY: 0,
  })
  if (applied instanceof Error) return cursor_failed(state, applied)
  cursor.enabled = false
  cursor.x = null
  return null
}

export const drop_hardware_cursor = async (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return null
  if (backend.cursorInHardware === true) await hide_hardware_cursor(state).catch(the_error)
  backend.cursorPlane = null
  backend.cursorState = null
  backend.cursorInHardware = false
  backend.cursorProxied = false
  backend.cursorBox = null
  backend.syncCursor = () => null
  state.cursorVisible = state.cursorHidden !== true
  return null
}

export const wrap_cursor_visibility = (state) => {
  const backend = state.backend
  const hide = backend.hide_cursor
  const show = backend.show_cursor
  backend.hide_cursor = () => {
    state.cursorVisible = false
    return typeof hide === 'function' ? hide() : null
  }
  backend.show_cursor = () => {
    state.cursorVisible = true
    return typeof show === 'function' ? show() : null
  }
  return null
}

export const install_hardware_cursor = (state, plane, caps = {}) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return
  backend.cursorPlane = plane ?? null
  backend.cursorInHardware = plane !== null && plane !== undefined
  backend.cursorProxied = false
  backend.cursorState = plane === null || plane === undefined
    ? null
    : {
      plane,
      maxWidth: caps.width ?? CURSOR_MIN,
      maxHeight: caps.height ?? CURSOR_MIN,
      handle: 0,
      image: null,
      width: 0,
      height: 0,
      bufferSize: 0,
      x: null,
      y: null,
      reload: false,
      enabled: false,
      failed: false,
      reported: false,
      moved: false,
      legacy: false,
      legacyLogged: false,
    }
  backend.set_cursor = () => null
  backend.syncCursor = () => sync_cursor(state)
  backend.hide_cursor = () => hide_hardware_cursor(state)
}
