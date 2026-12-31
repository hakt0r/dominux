import { BUILTIN_SHAPES } from './cursor-art.js'
import { renderer_of } from '../server/render_ops.js'
import { drawable_image } from '../server/drawables.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { bind_state_aliases, is_core_master, pointer_of, resolve_master } from 'rt:x11/server/input/masters.js'
import { the_error } from '../async.js'
import { trace } from '../server/trace.js'
import { cursor_bytes, ink_rows, premultiplied_pixels } from './cursor-pixels.js'
export const CURSOR_WIDTH = 24, CURSOR_HEIGHT = 24
const CURSOR_CACHE_LIMIT = 128
const CORE_FIELDS = {
  image: 'cursor',
  pixels: 'cursorPixels',
  mask: 'cursorMask',
  hotspot: 'cursorHot',
  visible: 'cursorVisible',
  serial: 'cursorSerial',
  resourceId: 'pointerCursor',
  imageHandle: 'cursorImage',
}
const PAIR_FIELDS = {
  image: 'image',
  pixels: 'pixels',
  mask: 'mask',
  hotspot: 'hotspot',
  visible: 'visible',
  serial: 'serial',
  resourceId: 'resourceId',
  imageHandle: 'imageHandle',
}
const field_view = (target, fields, core) =>
  Object.defineProperties(
    { core },
    Object.fromEntries(
      Object.entries(fields).map(([name, key]) => [name, {
        enumerable: true,
        configurable: true,
        get: () => target[key],
        set: (value) => {
          target[key] = value
        },
      }]),
    ),
  )
const VIEWS = new WeakMap()
const cached_view = (target, fields, core) => {
  let view = VIEWS.get(target)
  if (view === undefined) {
    view = field_view(target, fields, core)
    VIEWS.set(target, view)
  }
  return view
}
export const cursor_view = (state, master = null) => {
  bind_state_aliases(state)
  const resolved = resolve_master(state, master)
  const pair = resolved !== null && state.input?.masters instanceof Map ? resolved : null
  if (pair === null || is_core_master(state, pair)) return cached_view(state, CORE_FIELDS, true)
  return cached_view(pair.cursor, PAIR_FIELDS, false)
}
const cache_map = (state) => {
  if (!(state.input?.cursorImages instanceof Map)) state.input = { ...(state.input ?? {}), cursorImages: new Map() }
  return state.input.cursorImages
}
const entry_in_use = (state, entry) => {
  if (entry.image == null) return false
  if (state.cursorImage === entry.image || state.cursorMask === entry.image) return true
  const masters = state.input?.masters
  if (!(masters instanceof Map)) return false
  for (const pair of masters.values()) {
    if (pair?.cursor?.imageHandle === entry.image || pair?.cursor?.mask === entry.image) return true
  }
  return false
}
const evict_cursors = (state) => {
  const entries = cache_map(state)
  if (entries.size <= CURSOR_CACHE_LIMIT) return null
  const renderer = renderer_of(state)
  for (const [key, entry] of entries) {
    if (entries.size <= CURSOR_CACHE_LIMIT) break
    if (entry_in_use(state, entry)) continue
    entries.delete(key)
    if (renderer !== null && entry.image != null) renderer.free_image(entry.image)
  }
  return null
}
const cached_cursor = (state, key) => {
  if (key == null) return null
  const entries = cache_map(state), entry = entries.get(key)
  if (entry === undefined) return null
  entries.delete(key)
  entries.set(key, entry)
  return entry
}
const remember_cursor = (state, key, fields, image) => {
  if (key == null) return
  const entry = { ...fields }
  Object.defineProperty(entry, 'image', { value: image, enumerable: false, configurable: true, writable: true })
  const entries = cache_map(state)
  entries.delete(key)
  entries.set(key, entry)
  evict_cursors(state)
}
const bump_serial = (state, view) => {
  const next = (view.serial ?? 0) + 1
  view.serial = next
  if (view.core === true) state.cursorSerialMark = { cursor: view.image, pixels: view.pixels }
  return next
}
const upload_cursor = (state, bytes, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const image = renderer.image(width, height)
  if (image == null || image instanceof Error) return null
  Promise.resolve(renderer.upload(image, {
    x: 0,
    y: 0,
    width,
    height,
    stride: width * 4,
    bytes: premultiplied_pixels(bytes),
  })).catch(the_error)
  return image
}
const upload = (state, master = null) => {
  if (state.backend !== null && typeof state.backend?.set_cursor === 'function') {
    const view = cursor_view(state, master)
    state.backend.set_cursor(view.image, master)
  }
}
const repaint_cursor = (state, master = null) => {
  const backend = state.backend
  if (backend == null) return null
  if (backend.headless !== true && (backend.cursorInHardware === true || backend.cursorProxied === true)) return null
  if (state.cursorHidden === true) return null
  const view = cursor_view(state, master)
  if (view.visible === false) return null
  const pointer = pointer_of(state, master) ?? state.input?.pointer
  if (pointer == null) return null
  const cursor = view.image ?? {}, width = view.imageHandle?.width ?? cursor.width ?? 0
  const height = view.imageHandle?.height ?? cursor.height ?? 0
  if (!(width > 0) || !(height > 0)) return null
  const x = Math.round(pointer.x ?? 0) - (cursor.hotspotX ?? 0), y = Math.round(pointer.y ?? 0) - (cursor.hotspotY ?? 0)
  mark_damage(state, state.screen.root, x, y, width, height)
  return null
}
const remember_builtin = (state, shape, name, master = null) => {
  const view = cursor_view(state, master)
  const key = `shape:${name}`
  let cached = cached_cursor(state, key)
  if (cached === null) {
    const image = upload_cursor(state, shape.bytes, shape.width, shape.height)
    remember_cursor(state, key, {
      key,
      name,
      width: shape.width,
      height: shape.height,
      hotspotX: shape.hotspotX,
      hotspotY: shape.hotspotY,
      pixels: shape.bytes,
      mask: null,
    }, image)
    cached = cached_cursor(state, key)
  }
  const changed = view.pixels !== cached.pixels || view.image?.name !== name
  view.image = {
    name,
    width: cached.width,
    height: cached.height,
    hotspotX: cached.hotspotX,
    hotspotY: cached.hotspotY,
  }
  view.pixels = cached.pixels
  view.mask = null
  view.hotspot = { x: cached.hotspotX, y: cached.hotspotY }
  view.imageHandle = cached.image
  if (changed) view.serial = bump_serial(state, view)
  trace('cursor/builtin', () => ({ width: shape.width, height: shape.height, master: view.resourceId }))
  repaint_cursor(state, master)
}
export const set_cursor = (state, name = 'default', master = null) => {
  const known = BUILTIN_SHAPES[name] ?? BUILTIN_SHAPES.default
  const resolved = BUILTIN_SHAPES[name] === undefined ? 'default' : name, view = cursor_view(state, master)
  view.visible = view.core === true ? state.cursorHidden !== true : true
  remember_builtin(state, known, resolved, master)
  upload(state, master)
  return view.image
}
export const hide_cursor = (state) => {
  state.cursorHidden = true
  state.cursorVisible = false
  if (typeof state.backend?.hide_cursor === 'function') state.backend.hide_cursor()
}
export const show_cursor = (state) => {
  state.cursorHidden = false
  state.cursorVisible = true
  const view = cursor_view(state)
  if (view.image == null) set_cursor(state, 'default')
  else upload(state)
  return view.image
}
const record_of = (state, value) => {
  if (value == null) return null
  if (typeof value === 'number') return state.resources.get(value) ?? null
  if (value.type === 'picture') return value.drawableRecord ?? state.resources.get(value.drawable) ?? null
  return value
}
export const read_pixels = async (state, image, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null || image === null) return null
  const pixels = await Promise.resolve(renderer.readback(image, { x: 0, y: 0, width, height })).catch(the_error)
  return pixels instanceof Error ? null : pixels
}
const copy_image = (renderer, image, width, height) => {
  const copy = renderer.image(width, height)
  if (copy == null || copy instanceof Error) return null
  renderer.queue({
    kind: 'copy',
    target: copy,
    image,
    src: { x: 0, y: 0, width, height },
    dst: { x: 0, y: 0, width, height },
    op: 'src',
  })
  return copy
}
const capture_image = (state, renderer, record, width, height) => {
  if (record === null) return null
  const image = drawable_image(state, record)
  if (image == null) return null
  return copy_image(renderer, image, width, height)
}
const release_copy = (renderer, image) => {
  if (image != null && typeof renderer.free_image === 'function') renderer.free_image(image)
  return null
}
const capture_pixels = (state, source_record, mask_record, width, height) => {
  const renderer = renderer_of(state)
  if (renderer === null) return Promise.resolve({ source: null, mask: null })
  const source_copy = capture_image(state, renderer, source_record, width, height)
  const mask_copy = capture_image(state, renderer, mask_record, width, height)
  if (source_copy === null) return Promise.resolve({ source: null, mask: null })
  return (async () => {
    const source = await read_pixels(state, source_copy, width, height)
    const mask = mask_record === null ? null : await read_pixels(state, mask_copy, width, height)
    release_copy(renderer, source_copy), release_copy(renderer, mask_copy)
    return { source, mask }
  })().catch(the_error)
}
const snapshot_pixels = async (state, source_record, mask_record, width, height, fore, back) => {
  const captured = capture_pixels(state, source_record, mask_record, width, height), pixels = await captured
  if (pixels instanceof Error || pixels.source === null) return null
  return cursor_bytes(
    pixels.source,
    pixels.mask,
    width,
    height,
    fore,
    back,
    source_record?.depth ?? 0,
    mask_record?.depth ?? 0,
  )
}
const activate_bytes = (state, bytes, width, height, xhot, yhot, master = null, cacheKey = null) => {
  const view = cursor_view(state, master)
  let cached = cached_cursor(state, cacheKey)
  if (cached !== null) {
    bytes = cached.pixels
    width = cached.width
    height = cached.height
    xhot = cached.hotspotX
    yhot = cached.hotspotY
  }
  const reusable = view.imageHandle != null && view.pixels === bytes &&
    view.image?.width === width && view.image?.height === height
  const image = cached !== null && cached.image != null
    ? cached.image
    : (reusable ? view.imageHandle : upload_cursor(state, bytes, width, height))
  if (cached !== null && (cached.image == null)) cached.image = image
  if (cacheKey != null && cached === null) {
    remember_cursor(state, cacheKey, {
      key: cacheKey,
      width,
      height,
      hotspotX: xhot,
      hotspotY: yhot,
      pixels: bytes,
      mask: null,
      sourceId: view.image?.sourceId,
    }, image)
  }
  trace('cursor/pixmaps', () => ({ width, height, ink: ink_rows(bytes), hotspotX: xhot, hotspotY: yhot }))
  const keyChanged = cacheKey != null && view.image?.key !== cacheKey
  const changed = view.pixels !== bytes || view.image?.width !== width || view.image?.height !== height ||
    view.image?.hotspotX !== xhot || view.image?.hotspotY !== yhot || keyChanged
  Object.assign(view, {
    imageHandle: image,
    pixels: bytes,
    mask: null,
    hotspot: { x: xhot, y: yhot },
    image: {
      ...(view.image ?? {}),
      width,
      height,
      hotspotX: xhot,
      hotspotY: yhot,
      ...(cacheKey != null ? { key: cacheKey } : {}),
    },
  })
  if (changed) view.serial = bump_serial(state, view)
  upload(state, master), repaint_cursor(state, master)
  return image
}
export const cursor_from_pixmaps = async (
  state,
  source,
  mask,
  fore,
  back,
  xhot = 0,
  yhot = 0,
  into = null,
  master = null,
  cacheKey = null,
) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  if (into === null && cacheKey != null) {
    const cached = cached_cursor(state, cacheKey)
    if (cached !== null) {
      return activate_bytes(
        state,
        cached.pixels,
        cached.width,
        cached.height,
        cached.hotspotX,
        cached.hotspotY,
        master,
        cacheKey,
      )
    }
  }
  if (into === null && source != null && source.type === 'cursor' && source.pixels instanceof Uint8Array) {
    const width = source.width ?? CURSOR_WIDTH, height = source.height ?? CURSOR_HEIGHT
    return activate_bytes(state, source.pixels, width, height, xhot, yhot, master, cacheKey)
  }
  const source_record = record_of(state, source)
  const mask_record = mask === 0 || mask == null ? null : record_of(state, mask)
  const width = source_record?.width > 0
    ? source_record.width
    : (mask_record?.width > 0 ? mask_record.width : CURSOR_WIDTH)
  const height = source_record?.height > 0
    ? source_record.height
    : (mask_record?.height > 0 ? mask_record.height : CURSOR_HEIGHT)
  if (into !== null) {
    Object.assign(into, { width, height, hotspotX: xhot, hotspotY: yhot, pixels: undefined })
    const job = snapshot_pixels(state, source_record, mask_record, width, height, fore, back).then((bytes) => {
      if (bytes instanceof Uint8Array) into.pixels = bytes
      return bytes
    })
    into.snapshot = job
    return job
  }
  const bytes = await snapshot_pixels(state, source_record, mask_record, width, height, fore, back)
  if (bytes === null) return null
  return activate_bytes(state, bytes, width, height, xhot, yhot, master, cacheKey)
}
export const cursor_size = (state, master = null) => {
  const image = cursor_view(state, master).image ?? {}
  return { width: image.width ?? CURSOR_WIDTH, height: image.height ?? CURSOR_HEIGHT }
}
