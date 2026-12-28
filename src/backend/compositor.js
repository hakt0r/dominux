// compositor — stacks mapped windows onto the scanout image through render_ops.
// Only damaged rectangles are touched; the root wallpaper lives in its own
// cached layer so a tiled background is rasterised once, not once per frame.

import { intersect, intersect_rect, subtract_rect } from 'rt:x11/server/regions.js'
import { absolute_position, root_window } from 'rt:x11/server/windows.js'
import { render_shaped, render_shape } from 'rt:x11/server/shapes.js'
import { tracing } from 'rt:io'
import { drawable_image, tile_pixmap } from '../server/drawables.js'
import { source_image, source_token } from '../server/present-source.js'
import { trace } from '../server/trace.js'
import { coalesce_rects } from '../server/damage-frame.js'
import { fill, image as paint_image, renderer_of, to_color } from '../server/render_ops.js'
import { hash_export_rect } from './vk/hash.js'
import { window_opaque } from './scanout.js'
import { compose_and_present_heads } from './head-present.js'
import { resolve_master } from 'rt:x11/server/input/masters.js'

const INPUT_ONLY = 2
const MAX_CLIP_RECTS = 8
const HASH_SIZE = 32
const the_error = (error) => error
const the_null = () => null

const to_physical = (state, rect) => state.view?.active === true ? state.view.rect(rect) : rect

const physical_rects = (state, rects) =>
  state.view?.active === true ? rects.map((box) => state.view.rect(box)) : rects

const box_of = (state, window) => {
  const origin = absolute_position(state, window)
  return { x: origin.x, y: origin.y, width: window.width, height: window.height }
}

const outer_of = (window, box) => ({
  x: box.x - window.borderWidth,
  y: box.y - window.borderWidth,
  width: box.width + window.borderWidth * 2,
  height: box.height + window.borderWidth * 2,
})

const BORDER_TILE_LIMIT = 256
const SCREEN_TILE_LIMIT = 16384

const border_pixmap = (state, window) => {
  const id = window.attributes.borderPixmap
  if (!(id > 1)) return null
  const pixmap = state.resources.get(id)
  if (pixmap === undefined || pixmap === null || pixmap.type !== 'pixmap') return null
  return pixmap
}

const clip_rects = (clip) => Array.isArray(clip) ? clip : [clip]

const draw_border_tiles = (state, destination, pixmap, image, edge, clip) => {
  const tileWidth = pixmap.width
  const tileHeight = pixmap.height
  if (!(tileWidth > 0) || !(tileHeight > 0)) return
  const columns = Math.ceil(edge.width / tileWidth)
  const rows = Math.ceil(edge.height / tileHeight)
  if (columns * rows > BORDER_TILE_LIMIT) return
  const src = { x: 0, y: 0, width: tileWidth, height: tileHeight }
  const physicalClip = to_physical(state, clip)
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const dst = { x: edge.x + column * tileWidth, y: edge.y + row * tileHeight, width: tileWidth, height: tileHeight }
      paint_image(state, destination, image, src, to_physical(state, dst), 'src', { clip: physicalClip })
    }
  }
}

const draw_border = (state, destination, window, box, clip) => {
  const width = window.borderWidth
  if (width <= 0) return
  const pixmap = border_pixmap(state, window)
  const image = pixmap === null ? null : drawable_image(state, pixmap)
  const pixel = window.attributes.borderPixel ?? 0
  const edges = [
    { x: box.x - width, y: box.y - width, width: box.width + width * 2, height: width },
    { x: box.x - width, y: box.y + box.height, width: box.width + width * 2, height: width },
    { x: box.x - width, y: box.y, width, height: box.height },
    { x: box.x + box.width, y: box.y, width, height: box.height },
  ]
  for (const area of clip_rects(clip)) {
    for (const edge of edges) {
      const part = intersect_rect(edge, area)
      if (part === null) continue
      if (image === null) fill(state, destination, to_physical(state, part), pixel, 'src', to_physical(state, part))
      else draw_border_tiles(state, destination, pixmap, image, edge, part)
    }
  }
}

// Every layer is drawn once per damage rect with its scissor clipped to what
// no opaque layer above it already covers; a fully covered layer draws nothing.
const cut = (rects, box) => rects.flatMap((part) => subtract_rect(part, box))

const uncovered = (rects, occluders) => {
  let visible = rects
  for (const box of occluders) {
    if (visible.length === 0 || visible.length >= MAX_CLIP_RECTS) return visible
    visible = cut(visible, box)
  }
  return visible
}

const occluders_above = (occluders, rank) => {
  const boxes = []
  for (let index = occluders.length - 1; index >= 0; index--) {
    if (occluders[index].rank <= rank) break
    boxes.push(occluders[index].box)
  }
  return boxes
}

const is_opaque = (state, window, image) => image.opaque === true || window_opaque(state, window)

const occluder_box = (state, window) => {
  const origin = absolute_position(state, window)
  return { x: origin.x, y: origin.y, width: window.width, height: window.height }
}

// A presented source is drawn in place of the window image, so a window with
// only a source is never "painted" in the drawable sense: when that source is
// dropped it must fall back to the background, not to an unfilled image.
const content_image = (state, window) => {
  const source = source_image(window)
  if (source !== null) return source
  return window.painted === true ? drawable_image(state, window) : null
}

const shape_clipped = (state, window) => {
  for (let current = window; current !== null && current !== undefined; ) {
    if (render_shaped(current)) return true
    if (current.parent === 0) break
    current = state.resources.get(current.parent)
  }
  return false
}

const occluders_of = (state, order) => {
  const occluders = []
  order.forEach((window, rank) => {
    if (shape_clipped(state, window)) return
    const image = content_image(state, window)
    if (image !== null && is_opaque(state, window, image)) occluders.push({ rank, box: occluder_box(state, window) })
  })
  return occluders
}

const scene_windows = (state) => {
  const order = []
  const visit = (window) => {
    if (window === null || window === undefined) return
    if (window.mapped !== true || window.class === INPUT_ONLY) return
    if (!(window.width > 0) || !(window.height > 0)) return
    order.push(window)
    for (const child of window.children) visit(state.resources.get(child))
  }
  const root = root_window(state)
  if (root !== null && root !== undefined) for (const child of root.children) visit(state.resources.get(child))
  return order
}

const scene_of = (state) => {
  const order = scene_windows(state)
  return { rank: new Map(order.map((window, index) => [window, index])), occluders: occluders_of(state, order) }
}

const clip_list = (clip) => Array.isArray(clip) ? clip : [clip]

const shape_clips = (window, box) => {
  const shape = render_shape(window)
  if (shape === null) return null
  return shape.map((part) => ({ x: box.x + part.x, y: box.y + part.y, width: part.width, height: part.height }))
}

const draw_window = (state, destination, window, parentClip, scene) => {
  if (window === null || window === undefined) return
  if (window.mapped !== true || window.class === INPUT_ONLY) return
  if (!(window.width > 0) || !(window.height > 0)) return
  const box = box_of(state, window)
  const outer = outer_of(window, box)
  const clips = clip_list(parentClip).map((part) => intersect_rect(outer, part)).filter((part) => part !== null)
  if (clips.length === 0) return
  const contentClips = clips.map((part) => intersect_rect(box, part)).filter((part) => part !== null)
  if (contentClips.length === 0) return
  const shape = shape_clips(window, box)
  const childClip = shape === null ? contentClips : intersect(contentClips, shape)
  const visible = uncovered(clips, occluders_above(scene.occluders, scene.rank.get(window) ?? -1))
  const drawn = shape === null ? visible : intersect(visible, shape)
  if (drawn.length > 0) draw_content(state, destination, window, box, drawn)
  if (childClip.length === 0) return
  for (const child of window.children) draw_window(state, destination, state.resources.get(child), childClip, scene)
}

const draw_content = (state, destination, window, box, visible) => {
  draw_border(state, destination, window, box, visible)
  const physicalBox = to_physical(state, box)
  const physicalClip = physical_rects(state, visible)
  const image = content_image(state, window)
  if (image === null) {
    if (window.painted === true && window.attributes.backgroundNone !== true) {
      fill(state, destination, physicalBox, window.attributes.backgroundPixel, 'src', physicalClip)
    }
    return
  }
  const opaque = is_opaque(state, window, image)
  paint_image(state, destination, image, { x: 0, y: 0, width: window.width, height: window.height },
    physicalBox, opaque ? 'src' : 'over', { clip: physicalClip, opaque })
}

const cursor_pairs = (state) => {
  const masters = state.input?.masters
  if (masters instanceof Map && masters.size > 0) return [...masters.values()]
  return [null]
}

const cursor_view_of = (state, pair) => {
  const core_id = state.input?.core?.pointer ?? 2
  if (pair === null || pair === undefined || pair.pointerId === core_id) {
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
  if (pair === null || pair === undefined) return true
  const resolved = typeof pair === 'object' ? pair : resolve_master(state, pair)
  if (resolved === null || resolved === undefined) return false
  const owner = state.backend?.cursorOwner ?? state.input?.core?.pointer ?? 2
  return cursor_view_of(state, resolved).id === owner
}

const draw_cursor = (state, destination, clip) => {
  if (state.backend?.cursorProxied === true) return
  const physicalClip = to_physical(state, clip)
  for (const pair of cursor_pairs(state)) {
    if (cursor_in_backend(state, pair)) continue
    const view = cursor_view_of(state, pair)
    if (view.image === null || view.image === undefined || view.visible !== true) continue
    const width = view.image.width ?? view.meta.width ?? 0
    const height = view.image.height ?? view.meta.height ?? 0
    if (!(width > 0) || !(height > 0)) continue
    const x = Math.round(view.pointer.x) - (view.meta.hotspotX ?? 0)
    const y = Math.round(view.pointer.y) - (view.meta.hotspotY ?? 0)
    const opts = view.mask === null || view.mask === undefined
      ? { clip: physicalClip }
      : { clip: physicalClip, mask: view.mask, maskSrc: { x: 0, y: 0, width, height } }
    paint_image(state, destination, view.image, { x: 0, y: 0, width, height }, { x, y, width, height }, 'over', opts)
  }
}

const drop_splash = (state) => {
  const backend = state.backend
  const cached = backend?.splash
  if (cached === undefined || cached === null) return null
  renderer_of(state)?.free_image?.(cached.image)
  backend.splash = null
  return null
}

const splash_image = (state) => {
  const splash = state.splash
  if (splash === null || splash === undefined || splash.active !== true) return drop_splash(state)
  const frame = splash.frame(Date.now())
  const backend = state.backend
  if (frame === null || backend === null || backend === undefined) return frame === null ? drop_splash(state) : null
  const renderer = renderer_of(state)
  if (renderer === null) return null
  let cached = backend.splash
  if (cached === undefined || cached === null || cached.width !== frame.width || cached.height !== frame.height) {
    if (cached !== undefined && cached !== null) renderer.free_image(cached.image)
    const image = renderer.image(frame.width, frame.height)
    if (image === null || image === undefined || image instanceof Error) return null
    cached = { image, width: frame.width, height: frame.height, version: null }
    backend.splash = cached
  }
  if (cached.version !== frame.version) {
    renderer.queue({ kind: 'upload', image: cached.image, x: 0, y: 0, width: frame.width, height: frame.height,
      stride: frame.width * 4, bytes: frame.pixels })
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
  return pixmap !== null && pixmap !== undefined && pixmap.type === 'pixmap' ? pixmap : null
}

const wallpaper_key = (state, root, pixmap) => [
  state.screen.width, state.screen.height, state.backend?.layoutKey ?? '', root.attributes.backgroundPixel ?? 0,
  pixmap?.id ?? 0, pixmap?.image ?? null, pixmap?.width ?? 0, pixmap?.height ?? 0,
]

const same_key = (left, right) =>
  left.length === right.length && left.every((value, index) => value === right[index])

const ensure_wallpaper = (state, root, screen) => {
  const backend = state.backend
  const pixmap = wallpaper_pixmap(state, root)
  const key = wallpaper_key(state, root, pixmap)
  const cached = backend.wallpaper
  if (cached !== undefined && backend.wallpaperDirty !== true && same_key(cached.key, key)) return cached.image
  const renderer = renderer_of(state)
  const image = renderer.image(screen.width, screen.height)
  if (image === null || image === undefined || image instanceof Error) return null
  renderer.queue({ kind: 'fill', target: image, x: 0, y: 0, width: screen.width, height: screen.height,
    color: to_color(root.attributes.backgroundPixel ?? 0), op: 'src' })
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
  if (backend === null || backend === undefined) return false
  const renderer = renderer_of(state)
  const target = destination ?? backend.scanoutImage
  const root = root_window(state)
  if (renderer === null || target === null || target === undefined || root === null || root === undefined) return false
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  const wallpaper = ensure_wallpaper(state, root, screen)
  if (wallpaper === null) return false
  const scene = scene_of(state)
  const below = scene.occluders.map((occluder) => occluder.box)
  for (const box of rects) {
    paint_rect(state, target, wallpaper, box, below)
    for (const child of root.children) draw_window(state, target, state.resources.get(child), box, scene)
    draw_cursor(state, target, box)
    draw_splash(state, target, box)
  }
  return true
}

const logical_screen = (state) => state.view?.active === true
  ? { x: 0, y: 0, width: state.view.width, height: state.view.height }
  : { x: 0, y: 0, width: state.screen.width, height: state.screen.height }

export const compose = (state) => compose_rects(state, [logical_screen(state)])

export const compose_damage = (state, rects, destination = null) =>
  rects.length === 0 ? false : compose_rects(state, rects, destination)

// A composed frame can only land in a buffer the CRTC is not showing, is not
// about to show, and does not already hold a prepared frame. Three exports make
// that buffer available while a flip is in flight; with two the compositor would
// have to wait for every flip completion and would cap below one frame per
// vblank, which shows up as an uneven 1/2-vblank cadence on a 120 Hz panel.
export const free_export = (backend) => {
  const images = backend.exportImages
  if (images === null || images === undefined) return null
  for (let index = 0; index < images.length; index++) {
    if (index === backend.primeFront || index === backend.primeFlipTo || index === backend.primeStaged) continue
    return index
  }
  return null
}

// Every export buffer must also receive the damage that landed while it was off
// screen, so each one carries its own list of missed rectangles.
const missed_for = (backend, index) => {
  const lists = backend.primeMissed
  if (lists === null || lists === undefined) return []
  return lists[index] ?? []
}

const record_missed = (backend, index, rects) => {
  const lists = backend.primeMissed
  if (lists === null || lists === undefined) return
  for (let other = 0; other < lists.length; other++) {
    if (other === index) lists[other] = []
    else lists[other] = coalesce_rects([...lists[other], ...rects])
  }
}

// A retained source is the client's live buffer, not a copy: it is sampled at
// compose time, so whichever export buffer composes next sees the newest frame.
// Damage propagation alone cannot repair a buffer that composed an older frame
// while the source moved on, so every buffer also re-samples any window whose
// source — or whose opaque/`src` decision, which marks no damage — changed
// since that buffer last composed it.
const source_boxes = (state, backend, index) => {
  const tables = backend.primeSources ?? (backend.primeSources = [])
  const image = backend.exportImages[index]
  if (tables[index] === undefined || tables[index].image !== image) {
    tables[index] = { image, seen: new Map(), shade: new Map() }
  }
  const table = tables[index]
  const boxes = []
  const updates = []
  for (const window of scene_windows(state)) {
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
  const backend = state.backend
  if (backend?.multihead === true) return compose_and_present_heads(state, rects, compose_damage)
  const renderer = renderer_of(state)
  const bounds = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  const current = coalesce_rects(rects, bounds)
  const index = free_export(backend)
  if (index !== null) backend.primeBack = index
  const target = index === null ? null : backend.exportImages[index]
  const missed = index === null ? [] : missed_for(backend, index)
  const sources = index === null ? { boxes: [], apply: the_null } : source_boxes(state, backend, index)
  const base = target === null ? current : coalesce_rects([...missed, ...current], bounds)
  const damage = sources.boxes.length === 0 ? base : coalesce_rects([...base, ...sources.boxes], bounds)
  if (index !== null && tracing() === true) await trace_hash(backend, state, index)
  if (!compose_damage(state, damage, target)) {
    return new Error('dominux: composition is unavailable')
  }
  if (index !== null) record_missed(backend, index, current)
  state.frameComposed?.(state, index)
  trace('compose', { index, rects: damage.length })
  const flushed = await Promise.resolve(renderer.flush({ wait: false })).catch(the_error)
  if (flushed instanceof Error) return flushed
  if (index !== null) sources.apply()
  const present = state.backend.presentScanout
  return typeof present === 'function' ? present(state, rects) : null
}
