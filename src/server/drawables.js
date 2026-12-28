import { EVENT_MASK } from 'rt:x11/server/protocol/opcodes.js'
import { expose_event } from 'rt:x11/server/protocol/events.js'
import { IMAGE_TILING_DRM_MODIFIER, import_dmabuf } from '../backend/vkimage.js'
import { DRM_FORMAT_ARGB8888, DRM_FORMAT_XRGB8888 } from '../backend/drm.js'
import { mark_damage } from 'rt:x11/server/damage.js'
import { deliver_masked } from 'rt:x11/server/events.js'
import { is_viewable } from 'rt:x11/server/windows.js'
import { fill, image as paint_image, renderer_of } from './render_ops.js'
import { detach, detach_pixmap } from './present-source.js'
import { the_error } from '../async.js'
const TILE_LIMIT = 256
export const FILL_TILE_LIMIT = 65536
const IMAGES = new WeakMap()
const DMABUF_IMPORT = Object.freeze({ tiling: IMAGE_TILING_DRM_MODIFIER, checkStride: true })
const cached = (record) => record?.image ?? IMAGES.get(record) ?? null
const release = (renderer, record, current) => {
  if (typeof renderer.free_image === 'function') renderer.free_image(current)
  if (record.image === current) {
    record.image = null
    record.imageWidth = 0
    record.imageHeight = 0
  }
  IMAGES.delete(record)
}
const preserve = (renderer, previous, image) => {
  const width = Math.min(previous.width, image.width)
  const height = Math.min(previous.height, image.height)
  if (!(width > 0) || !(height > 0)) return
  const area = { x: 0, y: 0, width, height }
  renderer.queue({ kind: 'copy', target: image, image: previous, src: area, dst: area, op: 'src' })
}
const remember = (record, image) => {
  image.opaque = record.depth === 24
  record.image = image
  record.imageWidth = record.width
  record.imageHeight = record.height
  record.importing = false
  IMAGES.set(record, image)
  return image
}
export const drawable_image = (state, record) => {
  const renderer = renderer_of(state)
  if (renderer === null || record == null) return null
  if (!(record.width > 0) || !(record.height > 0)) return null
  if (record.type === 'pixmap' && record.fd >= 0 && cached(record) === null) {
    if (record.importing !== true) {
      record.importing = true
      image_for_pixmap(state, record).catch(the_error)
    }
    return null
  }
  const current = cached(record)
  if (current !== null && record.imageWidth >= record.width && record.imageHeight >= record.height) return current
  const image = renderer.image(record.width, record.height)
  if (image == null || image instanceof Error) return null
  if (current !== null) {
    preserve(renderer, current, image)
    release(renderer, record, current)
    notify_exposed(state, record)
  }
  return remember(record, image)
}
const import_pixmap_image = async (state, pixmap) => {
  const ctx = state.backend?.vulkan ?? null
  if (ctx === null || !(pixmap.fd >= 0)) return null
  const format = (pixmap.depth ?? 24) === 32 ? DRM_FORMAT_ARGB8888 : DRM_FORMAT_XRGB8888
  const stride = pixmap.stride > 0 ? pixmap.stride : pixmap.width * 4
  const imported = await Promise.resolve(
    import_dmabuf(
      ctx,
      pixmap.fd,
      pixmap.width,
      pixmap.height,
      stride,
      format,
      pixmap.modifier ?? 0n,
      BigInt(pixmap.offsets?.[0] ?? 0),
      DMABUF_IMPORT,
    ),
  ).catch(the_error)
  return imported instanceof Error ? null : imported
}
export const image_for_pixmap = async (state, pixmap) => {
  const renderer = renderer_of(state)
  if (renderer === null || pixmap == null) return null
  if (!(pixmap.width > 0) || !(pixmap.height > 0)) return null
  const current = cached(pixmap)
  if (current !== null && pixmap.imageWidth === pixmap.width && pixmap.imageHeight === pixmap.height) return current
  const imported = await import_pixmap_image(state, pixmap)
  if (imported != null) renderer.images?.add(imported)
  if (
    imported === null && pixmap.fd >= 0 && state.backend?.vulkan !== null && state.backend?.vulkan !== undefined &&
    renderer.software !== true
  ) {
    pixmap.importing = false
    return null
  }
  const image = imported ?? renderer.image(pixmap.width, pixmap.height)
  if (image == null || image instanceof Error) {
    pixmap.importing = false
    return null
  }
  return remember(pixmap, image)
}
export const mark_painted = (record) => {
  if (record != null && record.type === 'window') record.painted = true
  return null
}
export const scene_changed = (state) => {
  if (state.backend == null) return null
  state.backend.sceneDirty = true
  return null
}
const drop_sources = (record) => {
  if (record.type === 'pixmap') return detach_pixmap(record)
  if (record.type !== 'window') return []
  const source = detach(record)
  return source === null ? [] : [source]
}
const forget_sources = (state, record) => {
  for (const source of drop_sources(record)) {
    const window = state.resources.get(source.record?.window)
    if (record.type === 'pixmap' && window != null) mark_damage(state, window.id, 0, 0, window.width, window.height)
    state.presentSourceGone?.(state, source)
  }
}
export const drawable_destroy = (state, record) => {
  if (record == null) return
  forget_sources(state, record)
  const renderer = renderer_of(state), current = cached(record)
  if (renderer !== null && current !== null) release(renderer, record, current)
  record.backgroundSource = null
  record.importing = false
}
const mark_window_damage = (state, record, x, y, width, height) => {
  if (record != null) mark_damage(state, record.id, x, y, width, height)
}
const aligned = (value, origin, size) => origin + Math.floor((value - origin) / size) * size
export const tile_pixmap = (
  state,
  target,
  pixmap,
  area,
  op = 'src',
  clip = null,
  limit = TILE_LIMIT,
  origin = null,
) => {
  if (pixmap == null) return
  const source = drawable_image(state, pixmap)
  if (source === null || !(pixmap.width > 0) || !(pixmap.height > 0)) return
  const opts = clip === null ? {} : { clip }
  if (pixmap.width === 1 && pixmap.height === 1) {
    paint_image(state, target, source, { x: 0, y: 0, width: 1, height: 1 }, area, op, opts)
    return
  }
  const phase = origin ?? { x: 0, y: 0 }, left = aligned(area.x, phase.x, pixmap.width)
  const top = aligned(area.y, phase.y, pixmap.height), columns = Math.ceil((area.x + area.width - left) / pixmap.width)
  const rows = Math.ceil((area.y + area.height - top) / pixmap.height)
  if (columns * rows > limit) return
  const src = { x: 0, y: 0, width: pixmap.width, height: pixmap.height }
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const dst = {
        x: left + column * pixmap.width,
        y: top + row * pixmap.height,
        width: pixmap.width,
        height: pixmap.height,
      }
      paint_image(state, target, source, src, dst, op, opts)
    }
  }
}
const background_pixmap = (state, record) => {
  const pixmap = state.resources.get(record.attributes.backgroundPixmap)
  return pixmap != null && pixmap.type === 'pixmap' ? pixmap : null
}
const background_source = (state, record) => {
  const previous = record.backgroundState
  const next = { pixmap: record.attributes.backgroundPixmap, pixel: record.attributes.backgroundPixel }
  record.backgroundState = next
  if (previous === undefined || previous.pixmap !== next.pixmap) return background_pixmap(state, record)
  if (next.pixmap > 1) return record.backgroundSource ?? background_pixmap(state, record)
  return null
}
const moved_parent = (record) => record.backgroundParent !== undefined && record.backgroundParent !== record.parent
const covered_by_child = (state, record) =>
  record.children.some((id) => {
    const child = state.resources.get(id)
    if (child == null || child.mapped !== true) return false
    const right = child.x + child.width + child.borderWidth * 2, bottom = child.y + child.height + child.borderWidth * 2
    return child.x <= 0 && child.y <= 0 && right >= record.width && bottom >= record.height
  })
export const window_background = (state, record) => {
  if (renderer_of(state) === null || record == null || record.type !== 'window') return
  if (!(record.width > 0) || !(record.height > 0)) return
  const reparented = moved_parent(record)
  record.backgroundParent = record.parent
  if (record.painted === true && record.id !== state.screen.root) return
  if (record.attributes.backgroundNone === true || covered_by_child(state, record)) return
  const image = drawable_image(state, record)
  if (image === null) return
  const pixmap = background_source(state, record)
  record.backgroundSource = pixmap
  if (!reparented || record.id === state.screen.root) {
    const area = { x: 0, y: 0, width: record.width, height: record.height }
    fill(state, image, area, record.attributes.backgroundPixel, 'src')
    if (pixmap !== null) tile_pixmap(state, image, pixmap, area)
  }
  record.painted = true
  mark_window_damage(state, record, 0, 0, record.width, record.height)
}
const intersection = (rect, cut) => {
  const left = Math.max(rect.x, cut.x)
  const top = Math.max(rect.y, cut.y), right = Math.min(rect.x + rect.width, cut.x + cut.width)
  const bottom = Math.min(rect.y + rect.height, cut.y + cut.height)
  return right > left && bottom > top ? { left, top, right, bottom } : null
}
const subtract = (rect, cut) => {
  const hit = intersection(rect, cut)
  if (hit === null) return [rect]
  return [
    { x: rect.x, y: rect.y, width: rect.width, height: hit.top - rect.y },
    { x: rect.x, y: hit.bottom, width: rect.width, height: rect.y + rect.height - hit.bottom },
    { x: rect.x, y: hit.top, width: hit.left - rect.x, height: hit.bottom - hit.top },
    { x: hit.right, y: hit.top, width: rect.x + rect.width - hit.right, height: hit.bottom - hit.top },
  ].filter((part) => part.width > 0 && part.height > 0)
}
const child_box = (child) => ({
  x: child.x,
  y: child.y,
  width: child.width + child.borderWidth * 2,
  height: child.height + child.borderWidth * 2,
})
const visible_regions = (state, record) =>
  record.children.reduce((rects, id) => {
    const child = state.resources.get(id)
    return child != null && child.mapped === true ? rects.flatMap((rect) => subtract(rect, child_box(child))) : rects
  }, [{ x: 0, y: 0, width: record.width, height: record.height }])
const notify_exposed = (state, record) => {
  if (record == null || record.type !== 'window') return 0
  if (!is_viewable(state, record)) return 0
  return visible_regions(state, record).reduce((count, box) =>
    count +
    deliver_masked(state, record, EVENT_MASK.Exposure, (client, seq) =>
      expose_event(seq, { window: record.id, ...box, count: 0 }, client.little)), 0)
}
export const notify_mapped = (state, record) => {
  if (record == null || record.type !== 'window') return 0
  return notify_exposed(state, record)
}
