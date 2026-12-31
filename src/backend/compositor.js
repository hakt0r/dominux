import { root_window } from 'rt:x11/server/windows.js'
import { tracing } from 'rt:io'
import { tile_pixmap } from '../server/drawables.js'
import { source_token } from '../server/present-source.js'
import { trace } from '../server/trace.js'
import { coalesce_rects } from '../server/damage-frame.js'
import { image as paint_image, renderer_of, to_color } from '../server/render_ops.js'
import { hash_export_rect } from './vk/hash.js'
import { window_opaque } from './scanout.js'
import { compose_and_present_heads } from './head-present.js'
import { resolve_master } from 'rt:x11/server/input/masters.js'
import { the_error, the_null } from '../async.js'
import { box_of, draw_window, scene_of, scene_windows, to_physical, uncovered } from './compositor-scene.js'
const HASH_SIZE = 32, SCREEN_TILE_LIMIT = 16384
const cursor_pairs = (state) => {
  const masters = state.input?.masters
  if (masters instanceof Map && masters.size > 0) return [...masters.values()]
  return [null]
}
const cursor_view_of = (state, pair) => {
  const core_id = state.input?.core?.pointer ?? 2
  if (pair == null || pair.pointerId === core_id) {
    return {
      id: core_id,
      image: state.cursorImage,
      meta: state.cursor ?? {},
      mask: state.cursorMask,
      pointer: state.input?.pointer ?? { x: 0, y: 0 },
      visible: state.cursorHidden !== true && state.cursorVisible !== false,
    }
  }
  const cursor = pair.cursor ?? {}
  return {
    id: pair.pointerId,
    image: cursor.imageHandle,
    meta: cursor.image ?? {},
    mask: cursor.mask,
    pointer: pair.pointer ?? { x: 0, y: 0 },
    visible: state.cursorHidden !== true && cursor.visible !== false,
  }
}
export const cursor_in_backend = (state, pair = null) => {
  if (state.backend?.cursorProxied === true) return true
  if (state.backend?.cursorInHardware !== true) return false
  if (pair == null) return true
  const resolved = typeof pair === 'object' ? pair : resolve_master(state, pair)
  if (resolved == null) return false
  const owner = state.backend?.cursorOwner ?? state.input?.core?.pointer ?? 2
  return cursor_view_of(state, resolved).id === owner
}
const draw_cursor = (state, destination, clip) => {
  if (state.backend?.cursorProxied === true) return
  const physicalClip = to_physical(state, clip)
  for (const pair of cursor_pairs(state)) {
    if (cursor_in_backend(state, pair)) continue
    const view = cursor_view_of(state, pair)
    if (view.image == null || view.visible !== true) continue
    const width = view.image.width ?? view.meta.width ?? 0, height = view.image.height ?? view.meta.height ?? 0
    if (!(width > 0) || !(height > 0)) continue
    const x = Math.round(view.pointer.x) - (view.meta.hotspotX ?? 0)
    const y = Math.round(view.pointer.y) - (view.meta.hotspotY ?? 0),
      opts = view.mask == null
        ? { clip: physicalClip }
        : { clip: physicalClip, mask: view.mask, maskSrc: { x: 0, y: 0, width, height } }
    paint_image(state, destination, view.image, { x: 0, y: 0, width, height }, { x, y, width, height }, 'over', opts)
  }
}
const drop_splash = (state) => {
  const backend = state.backend
  const cached = backend?.splash
  if (cached == null) return null
  renderer_of(state)?.free_image?.(cached.image)
  backend.splash = null
  return null
}
const splash_image = (state) => {
  const splash = state.splash
  if (splash == null || splash.active !== true) return drop_splash(state)
  const frame = splash.frame(Date.now()), backend = state.backend
  if (frame === null || backend == null) return frame === null ? drop_splash(state) : null
  const renderer = renderer_of(state)
  if (renderer === null) return null
  let cached = backend.splash
  if (cached == null || cached.width !== frame.width || cached.height !== frame.height) {
    if (cached != null) renderer.free_image(cached.image)
    const image = renderer.image(frame.width, frame.height)
    if (image == null || image instanceof Error) return null
    cached = { image, width: frame.width, height: frame.height, version: null }
    backend.splash = cached
  }
  if (cached.version !== frame.version) {
    renderer.queue({
      kind: 'upload',
      image: cached.image,
      x: 0,
      y: 0,
      width: frame.width,
      height: frame.height,
      stride: frame.width * 4,
      bytes: frame.pixels,
    })
    cached.version = frame.version
  }
  return cached.image
}
const draw_splash = (state, destination, clip) => {
  const image = splash_image(state)
  if (image === null) return
  const box = { x: 0, y: 0, width: image.width, height: image.height }
  paint_image(state, destination, image, box, to_physical(state, box), 'src', { clip: to_physical(state, clip) })
}
const wallpaper_pixmap = (state, root) => {
  const pixmap = root.backgroundState === undefined
    ? state.resources.get(root.attributes.backgroundPixmap)
    : root.backgroundSource
  return pixmap != null && pixmap.type === 'pixmap' ? pixmap : null
}
const wallpaper_key = (state, root, pixmap) => [
  state.screen.width,
  state.screen.height,
  state.backend?.layoutKey ?? '',
  root.attributes.backgroundPixel ?? 0,
  pixmap?.id ?? 0,
  pixmap?.image ?? null,
  pixmap?.width ?? 0,
  pixmap?.height ?? 0,
]
const same_key = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])
const ensure_wallpaper = (state, root, screen) => {
  const backend = state.backend
  const pixmap = wallpaper_pixmap(state, root), key = wallpaper_key(state, root, pixmap), cached = backend.wallpaper
  if (cached !== undefined && backend.wallpaperDirty !== true && same_key(cached.key, key)) return cached.image
  const renderer = renderer_of(state), image = renderer.image(screen.width, screen.height)
  if (image == null || image instanceof Error) return null
  renderer.queue({
    kind: 'fill',
    target: image,
    x: 0,
    y: 0,
    width: screen.width,
    height: screen.height,
    color: to_color(root.attributes.backgroundPixel ?? 0),
    op: 'src',
  })
  if (pixmap !== null) tile_pixmap(state, image, pixmap, screen, 'src', screen, SCREEN_TILE_LIMIT)
  if (cached !== undefined && cached.image !== image) renderer.free_image(cached.image)
  backend.wallpaper = { image, key }
  backend.wallpaperDirty = false
  return image
}
const paint_rect = (state, destination, wallpaper, box, occluders) => {
  for (const area of uncovered([box], occluders)) {
    const physical = to_physical(state, area)
    paint_image(state, destination, wallpaper, physical, physical, 'src', { clip: physical })
  }
}
const compose_rects = (state, rects, destination = null) => {
  const backend = state.backend
  if (backend == null) return false
  const renderer = renderer_of(state), target = destination ?? backend.scanoutImage, root = root_window(state)
  if (renderer === null || target == null || root == null) return false
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  const wallpaper = ensure_wallpaper(state, root, screen)
  if (wallpaper === null) return false
  const scene = scene_of(state), below = scene.occluders.map((occluder) => occluder.box)
  for (const box of rects) {
    paint_rect(state, target, wallpaper, box, below)
    for (const child of root.children) draw_window(state, target, state.resources.get(child), box, scene)
    draw_cursor(state, target, box)
    draw_splash(state, target, box)
  }
  return true
}
const logical_screen = (state) =>
  state.view?.active === true
    ? { x: 0, y: 0, width: state.view.width, height: state.view.height }
    : { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
export const compose = (state) => compose_rects(state, [logical_screen(state)])
export const compose_damage = (state, rects, destination = null) =>
  rects.length === 0 ? false : compose_rects(state, rects, destination)
export const free_export = (backend) => {
  const images = backend.exportImages
  if (images == null) return null
  for (let index = 0; index < images.length; index++) {
    if (index === backend.primeFront || index === backend.primeFlipTo || index === backend.primeStaged) continue
    return index
  }
  return null
}
const missed_for = (backend, index) => {
  const lists = backend.primeMissed
  if (lists == null) return []
  return lists[index] ?? []
}
const record_missed = (backend, index, rects) => {
  const lists = backend.primeMissed
  if (lists == null) return
  for (let other = 0; other < lists.length; other++) {
    if (other === index) lists[other] = []
    else lists[other] = coalesce_rects([...lists[other], ...rects])
  }
}
const source_boxes = (state, backend, index) => {
  const tables = backend.primeSources ?? (backend.primeSources = [])
  const image = backend.exportImages[index]
  if (tables[index] === undefined || tables[index].image !== image) {
    tables[index] = { image, seen: new Map(), shade: new Map() }
  }
  const table = tables[index], boxes = [], updates = []
  const alive = new Set()
  for (const window of scene_windows(state)) {
    alive.add(window.id)
    const token = source_token(window)
    if (token === null) {
      if (!table.seen.has(window.id)) continue
      boxes.push(box_of(state, window))
      updates.push([window.id, null, false])
      continue
    }
    const shade = window_opaque(state, window)
    if (table.seen.get(window.id) === token && table.shade.get(window.id) === shade) continue
    boxes.push(box_of(state, window))
    updates.push([window.id, token, shade])
  }
  const apply = () => {
    for (const [id, token, shade] of updates) {
      if (token === null) {
        table.seen.delete(id)
        table.shade.delete(id)
        continue
      }
      table.seen.set(id, token)
      table.shade.set(id, shade)
    }
    for (const id of table.seen.keys()) if (!alive.has(id)) table.seen.delete(id)
    for (const id of table.shade.keys()) if (!alive.has(id)) table.shade.delete(id)
  }
  return { boxes, apply }
}
const hash_rect = (state) => ({
  x: Math.max(0, (state.screen.width >> 1) - (HASH_SIZE >> 1)),
  y: Math.max(0, (state.screen.height >> 1) - (HASH_SIZE >> 1)),
  width: HASH_SIZE,
  height: HASH_SIZE,
})
const trace_hash = async (backend, state, index) => {
  const digest = await hash_export_rect(backend.exportImages[index], hash_rect(state)).catch(the_null)
  if (digest !== null) trace('compose-hash', { index, rect: digest.rect, h: digest.h })
  return null
}
export const compose_and_present = async (state, rects) => {
  const started = Date.now(), backend = state.backend
  if (backend?.multihead === true) return compose_and_present_heads(state, rects, compose_damage)
  const renderer = renderer_of(state), bounds = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  const current = coalesce_rects(rects, bounds), index = free_export(backend)
  if (index !== null) backend.primeBack = index
  const target = index === null ? null : backend.exportImages[index]
  const missed = index === null ? [] : missed_for(backend, index)
  const sources = index === null ? { boxes: [], apply: the_null } : source_boxes(state, backend, index)
  const base = target === null ? current : coalesce_rects([...missed, ...current], bounds)
  const damage = sources.boxes.length === 0 ? base : coalesce_rects([...base, ...sources.boxes], bounds)
  if (index !== null && tracing() === true) await trace_hash(backend, state, index)
  if (!compose_damage(state, damage, target)) return new Error('dominux: composition is unavailable')
  if (index !== null) record_missed(backend, index, current)
  state.frameComposed?.(state, index)
  const queued = Array.isArray(renderer.ops) ? renderer.ops.length : 0
  trace('compose', { index, rects: damage.length, ops: queued })
  const flushed = await Promise.resolve(renderer.flush({ wait: false })).catch(the_error)
  trace('composed', { ms: Date.now() - started, ops: queued, heads: 1 })
  if (flushed instanceof Error) return flushed
  if (index !== null) sources.apply()
  const present = state.backend.presentScanout
  const result = typeof present === 'function' ? await present(state, rects) : null
  state.metrics?.compose?.({ at: Date.now(), ms: Date.now() - started, rects: damage.length, heads: 1 })
  return result
}
