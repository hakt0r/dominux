// paint — backing lookup, upload/copy path and commit of a Wayland buffer into
// its X window (or a subsurface's parent).

import { mark_damage } from 'rt:x11/server/damage.js'
import { load_shim } from '../backend/shim.js'
import { drawable_image } from '../server/drawables.js'
import { image as paint_image, renderer_of } from '../server/render_ops.js'
import { plane_image } from './dmabuf.js'
import { surface_scale_for } from './outputs.js'
import { logical_to_pixels, session_scale } from './scale.js'
import { destination_pixels, source_rect } from './transform.js'
import { resize_entry_window } from './window.js'

const the_null = () => null
const the_error = (error) => error
const noop = () => {}

export const intersect_box = (left, right) => {
  const x = Math.max(left.x, right.x)
  const y = Math.max(left.y, right.y)
  const rightEdge = Math.min(left.x + left.width, right.x + right.width)
  const bottom = Math.min(left.y + left.height, right.y + right.height)
  return rightEdge > x && bottom > y ? { x, y, width: rightEdge - x, height: bottom - y } : null
}

const entry_scale = (state, entry) =>
  entry?.outputs instanceof Set && entry.outputs.size > 0 ? surface_scale_for(state, entry) : session_scale(state)

// The X window that actually backs a surface, and the surface origin inside it.
export const backing_of = (state, surfaces, entry) => {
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
    const parent = current.parent === null || current.parent === undefined ? null : surfaces.get(current.parent)
    const parentScale = parent === null || parent === undefined ? session_scale(state) : entry_scale(state, parent)
    x += logical_to_pixels(current.x ?? 0, parentScale)
    y += logical_to_pixels(current.y ?? 0, parentScale)
    if (current.canvas !== null) {
      const box = { x, y, width: current.canvas.width, height: current.canvas.height }
      clip = clip === null ? box : intersect_box(clip, box)
      if (clip === null) return null
    }
    current = parent
  }
  return null
}

export const drop_source = (state, entry) => {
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

const paint_source = (state, target, source, srcRect, geometry) => {
  const dst = {
    x: target.x + geometry.offX,
    y: target.y + geometry.offY,
    width: geometry.dest.width,
    height: geometry.dest.height,
  }
  const visible = intersect_box(dst, target.clip)
  if (visible === null) return null
  paint_image(state, target.window, source, srcRect, dst, 'over', { clip: target.clip })
  mark_damage(state, target.window.id, visible.x, visible.y, visible.width, visible.height)
  return visible
}

const identity_geometry = (event, geometry) =>
  geometry.src.x === 0 && geometry.src.y === 0 &&
  geometry.src.width === event.width && geometry.src.height === event.height &&
  geometry.dest.width === event.width && geometry.dest.height === event.height &&
  geometry.offX === 0 && geometry.offY === 0

const paint_bytes = (state, entry, target, event, bytes, geometry) => {
  const renderer = renderer_of(state)
  if (renderer === null) return null
  const stride = event.width * 4
  if (identity_geometry(event, geometry) && target.x === 0 && target.y === 0) {
    const visible = intersect_box({ x: 0, y: 0, width: event.width, height: event.height }, target.clip)
    if (visible === null) return null
    const image = drawable_image(state, target.window)
    if (image === null) return null
    renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: visible.width, height: visible.height, stride, bytes })
    mark_damage(state, target.window.id, 0, 0, visible.width, visible.height)
    return visible
  }
  const source = surface_source(state, entry, event.width, event.height)
  if (source === null) return null
  renderer.queue({ kind: 'upload', image: source, x: 0, y: 0, width: event.width, height: event.height, stride, bytes })
  return paint_source(state, target, source, geometry.src, geometry)
}

const copy_buffer = async (state, entry, target, commands, event, geometry) => {
  const shim = await load_shim().catch(the_null)
  const renderer = renderer_of(state)
  if (shim === null || renderer === null) return false
  const stride = event.width * 4
  const size = stride * event.height
  const destination = await shim.alloc(size).catch(the_null)
  if (destination === null) return false
  const copied = await commands.buffer_copy(event.b, destination, stride).catch(the_error)
  if (copied === 0) {
    const bytes = await shim.read_bytes(destination, size).catch(the_null)
    if (bytes !== null) paint_bytes(state, entry, target, event, bytes, geometry)
  }
  await shim.free(destination).catch(noop)
  return copied === 0
}

const geometry_of = (state, entry, event) => {
  const scale = entry_scale(state, entry)
  const offset_x = Number.isFinite(event.c) ? event.c : 0
  const offset_y = Number.isFinite(event.d) ? event.d : 0
  return {
    scale,
    src: source_rect(entry, event.width, event.height),
    dest: destination_pixels(entry, event.width, event.height, scale),
    offX: logical_to_pixels(offset_x, scale),
    offY: logical_to_pixels(offset_y, scale),
  }
}

export const commit_buffer = async (state, surfaces, entry, commands, event) => {
  if (event.b <= 0 || !(event.width > 0) || !(event.height > 0)) return null
  entry.buffer = { id: event.b, width: event.width, height: event.height }
  const geometry = geometry_of(state, entry, event)
  entry.canvas = { width: geometry.dest.width, height: geometry.dest.height }
  if (entry.kind === 'popup') resize_entry_window(state, entry, geometry.dest.width, geometry.dest.height)
  const target = backing_of(state, surfaces, entry)
  if (target === null) return { buffer: event.b, deferred: false, painted: false }
  const image = await plane_image(state, entry, commands, event.b)
  if (image !== null) {
    paint_source(state, target, image, geometry.src, geometry)
    entry.releaseDeferred = true
    return { buffer: event.b, deferred: true, painted: true }
  }
  const painted = await copy_buffer(state, entry, target, commands, event, geometry)
  entry.releaseDeferred = false
  return { buffer: event.b, deferred: false, painted }
}
