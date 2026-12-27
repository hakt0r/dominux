// cursor — built-in shapes plus BGRA cursor images sourced from pixmaps.

import { BUILTIN_SHAPES } from './cursor-art.js'
import { renderer_of } from '../server/render_ops.js'
import { drawable_image } from '../server/drawables.js'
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

export const cursor_names = () => Object.keys(BUILTIN_SHAPES)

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

const upload = (state) => {
  if (state.backend !== null && typeof state.backend?.set_cursor === 'function') state.backend.set_cursor(state.cursor)
}

const repaint_cursor = (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return null
  if (backend.headless !== true && (backend.cursorInHardware === true || backend.cursorProxied === true)) return null
  if (state.cursorVisible === false || state.cursorHidden === true) return null
  const pointer = state.input?.pointer
  if (pointer === null || pointer === undefined) return null
  const cursor = state.cursor ?? {}
  const width = state.cursorImage?.width ?? cursor.width ?? 0
  const height = state.cursorImage?.height ?? cursor.height ?? 0
  if (!(width > 0) || !(height > 0)) return null
  const x = Math.round(pointer.x ?? 0) - (cursor.hotspotX ?? 0)
  const y = Math.round(pointer.y ?? 0) - (cursor.hotspotY ?? 0)
  mark_damage(state, state.screen.root, x, y, width, height)
  return null
}

const remember_builtin = (state, shape) => {
  state.cursorImage = upload_cursor(state, shape.bytes, shape.width, shape.height)
  state.cursorPixels = shape.bytes
  state.cursorMask = null
  state.cursorHot = { x: shape.hotspotX, y: shape.hotspotY }
  trace('cursor/builtin', () => ({ width: shape.width, height: shape.height }))
  repaint_cursor(state)
}

export const set_cursor = (state, name = 'default') => {
  const known = BUILTIN_SHAPES[name] ?? BUILTIN_SHAPES.default
  state.cursor = {
    name: BUILTIN_SHAPES[name] === undefined ? 'default' : name,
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
  if (value.type === 'picture') return value.drawableRecord ?? state.resources.get(value.drawable) ?? null
  return value
}

const read_pixels = async (state, image, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null || image === null) return null
  const pixels = await Promise.resolve(renderer.readback(image, { x: 0, y: 0, width, height })).catch(the_error)
  return pixels instanceof Error ? null : pixels
}

const byte = (value) => Math.max(0, Math.min(FULL, Math.round((value ?? 0) / 0x101)))
const rgb = (color) => ({ r: byte(color?.red), g: byte(color?.green), b: byte(color?.blue) })
const lit = (pixels, offset) => pixels !== null && pixels !== undefined &&
  (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0
const mask_lit = (pixels, offset, depth) => {
  if (pixels === null || pixels === undefined) return false
  return depth === 32
    ? pixels[offset + 3] !== 0
    : (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0
}

const ink_rows = (bytes) => {
  let ink = 0
  for (let index = 3; index < bytes.length; index += 4) if (bytes[index] !== 0) ink++
  return ink
}

// Xorg's AllocARGBCursor treats an ARGB cursor as straight alpha when a fully
// transparent pixel still carries colour, then premultiplies the whole image.
const looks_straight = (pixels) => {
  if (pixels === null || pixels === undefined) return false
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] === 0 && (pixels[offset] | pixels[offset + 1] | pixels[offset + 2]) !== 0) return true
  }
  return false
}

const unpremultiply = (value, alpha) => Math.min(FULL, Math.round((value * FULL) / alpha))

const straight_pixel = (source, offset, straight) => {
  const alpha = source[offset + 3]
  if (alpha === 0) return null
  if (straight) return { b: source[offset], g: source[offset + 1], r: source[offset + 2], a: alpha }
  return {
    b: unpremultiply(source[offset], alpha),
    g: unpremultiply(source[offset + 1], alpha),
    r: unpremultiply(source[offset + 2], alpha),
    a: alpha,
  }
}

const alpha_cursor_bytes = (source, mask, width, height, straight, mask_depth) => {
  if (source === null || source === undefined) return null
  const bytes = new Uint8Array(width * height * 4)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    if (mask !== null && !mask_lit(mask, offset, mask_depth)) continue
    const pixel = straight_pixel(source, offset, straight)
    if (pixel === null) continue
    bytes[offset] = pixel.b
    bytes[offset + 1] = pixel.g
    bytes[offset + 2] = pixel.r
    bytes[offset + 3] = pixel.a
  }
  return bytes
}

const masked_cursor_bytes = (source, mask, width, height, fore, back, full_color, mask_depth) => {
  if (source === null && mask === null) return null
  const bytes = new Uint8Array(width * height * 4)
  const foreground = rgb(fore)
  const background = rgb(back)
  for (let index = 0; index < width * height; index++) {
    const offset = index * 4
    const covered = mask !== null
      ? mask_lit(mask, offset, mask_depth)
      : source !== null && (lit(source, offset) || source[offset + 3] > 0)
    if (!covered) continue
    const shape = source !== null && lit(source, offset) ? foreground : background
    const color = full_color && source !== null
      ? { b: source[offset], g: source[offset + 1], r: source[offset + 2] }
      : shape
    bytes[offset] = color.b
    bytes[offset + 1] = color.g
    bytes[offset + 2] = color.r
    bytes[offset + 3] = FULL
  }
  return bytes
}

const cursor_bytes = (source, mask, width, height, fore, back, depth, mask_depth) => {
  const straight = looks_straight(source)
  return (mask === null ? depth >= 24 : depth >= 32)
    ? alpha_cursor_bytes(source, mask, width, height, straight, mask_depth)
    : masked_cursor_bytes(source, mask, width, height, fore, back, depth >= 24, mask_depth)
}

const copy_image = (renderer, image, width, height) => {
  const copy = renderer.image(width, height)
  if (copy === null || copy === undefined || copy instanceof Error) return null
  renderer.queue({ kind: 'copy', target: copy, image, src: { x: 0, y: 0, width, height }, dst: { x: 0, y: 0, width, height }, op: 'src' })
  return copy
}

const capture_image = (state, renderer, record, width, height) => {
  if (record === null) return null
  const image = drawable_image(state, record)
  if (image === null || image === undefined) return null
  return copy_image(renderer, image, width, height)
}

const release_copy = (renderer, image) => {
  if (image !== null && image !== undefined && typeof renderer.free_image === 'function') renderer.free_image(image)
  return null
}

const capture_pixels = (state, source_record, mask_record, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null) return Promise.resolve({ source: null, mask: null })
  const source_copy = capture_image(state, renderer, source_record, width, height)
  const mask_copy = capture_image(state, renderer, mask_record, width, height)
  if (source_copy === null) return Promise.resolve({ source: null, mask: null })
  const read = async () => {
    const source = await read_pixels(state, source_copy, width, height)
    const mask = mask_record === null ? null : await read_pixels(state, mask_copy, width, height)
    release_copy(renderer, source_copy)
    release_copy(renderer, mask_copy)
    return { source, mask }
  }
  return read().catch(the_error)
}

const snapshot_pixels = async (state, source_record, mask_record, width, height, fore, back) => {
  const captured = capture_pixels(state, source_record, mask_record, width, height)
  const pixels = await captured
  if (pixels instanceof Error || pixels.source === null) return null
  return cursor_bytes(pixels.source, pixels.mask, width, height, fore, back,
    source_record?.depth ?? 0, mask_record?.depth ?? 0)
}

const activate_bytes = (state, bytes, width, height, xhot, yhot) => {
  const image = upload_cursor(state, bytes, width, height)
  trace('cursor/pixmaps', () => ({ width, height, ink: ink_rows(bytes), hotspotX: xhot, hotspotY: yhot }))
  state.cursorImage = image
  state.cursorPixels = bytes
  state.cursorMask = null
  state.cursorHot = { x: xhot, y: yhot }
  state.cursor = { ...(state.cursor ?? {}), width, height, hotspotX: xhot, hotspotY: yhot }
  upload(state)
  repaint_cursor(state)
  return image
}

export const cursor_from_pixmaps = async (state, source, mask, fore, back, xhot = 0, yhot = 0, into = null) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  if (into === null && source !== null && source !== undefined && source.type === 'cursor' && source.pixels instanceof Uint8Array) {
    const width = source.width ?? CURSOR_WIDTH
    const height = source.height ?? CURSOR_HEIGHT
    return activate_bytes(state, source.pixels, width, height, xhot, yhot)
  }
  const source_record = record_of(state, source)
  const mask_record = mask === 0 || mask === null || mask === undefined ? null : record_of(state, mask)
  const width = source_record?.width > 0 ? source_record.width : (mask_record?.width > 0 ? mask_record.width : CURSOR_WIDTH)
  const height = source_record?.height > 0 ? source_record.height : (mask_record?.height > 0 ? mask_record.height : CURSOR_HEIGHT)
  if (into !== null) {
    into.width = width
    into.height = height
    into.hotspotX = xhot
    into.hotspotY = yhot
    into.pixels = undefined
    const job = snapshot_pixels(state, source_record, mask_record, width, height, fore, back).then((bytes) => {
      if (bytes instanceof Uint8Array) into.pixels = bytes
      return bytes
    })
    into.snapshot = job
    return job
  }
  const bytes = await snapshot_pixels(state, source_record, mask_record, width, height, fore, back)
  if (bytes === null) return null
  return activate_bytes(state, bytes, width, height, xhot, yhot)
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
