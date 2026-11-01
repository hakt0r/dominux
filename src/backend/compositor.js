// compositor — stacks mapped windows onto the scanout image through render_ops.
// Only damaged rectangles are touched; the root wallpaper lives in its own
// cached layer so a tiled background is rasterised once, not once per frame.

import { intersect_rect } from '../server/regions.js'
import { absolute_position, root_window } from '../server/windows.js'
import { drawable_image, tile_pixmap } from '../server/drawables.js'
import { fill, image as paint_image, renderer_of, to_color } from '../server/render_ops.js'

const INPUT_ONLY = 2
const the_error = (error) => error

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

const draw_border_tiles = (state, pixmap, image, edge, clip) => {
  const tileWidth = pixmap.width
  const tileHeight = pixmap.height
  if (!(tileWidth > 0) || !(tileHeight > 0)) return
  const columns = Math.ceil(edge.width / tileWidth)
  const rows = Math.ceil(edge.height / tileHeight)
  if (columns * rows > BORDER_TILE_LIMIT) return
  const src = { x: 0, y: 0, width: tileWidth, height: tileHeight }
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const dst = { x: edge.x + column * tileWidth, y: edge.y + row * tileHeight, width: tileWidth, height: tileHeight }
      paint_image(state, state.backend.scanoutImage, image, src, dst, 'src', { clip })
    }
  }
}

const draw_border = (state, window, box, clip) => {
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
  for (const edge of edges) {
    if (image === null) fill(state, state.backend.scanoutImage, edge, pixel, 'src', clip)
    else draw_border_tiles(state, pixmap, image, edge, clip)
  }
}

const draw_window = (state, window, parentClip) => {
  if (window === null || window === undefined) return
  if (window.mapped !== true || window.class === INPUT_ONLY) return
  if (!(window.width > 0) || !(window.height > 0)) return
  const box = box_of(state, window)
  const clip = intersect_rect(outer_of(window, box), parentClip)
  if (clip === null) return
  const content = intersect_rect(box, clip)
  if (content === null) return
  draw_border(state, window, box, clip)
  if (window.painted === true) {
    const image = drawable_image(state, window)
    if (image === null) {
      if (window.attributes.backgroundNone !== true) {
        fill(state, state.backend.scanoutImage, box, window.attributes.backgroundPixel, 'src', content)
      }
    } else {
      paint_image(state, state.backend.scanoutImage, image, { x: 0, y: 0, width: window.width, height: window.height },
        { x: box.x, y: box.y, width: box.width, height: box.height }, 'over', { clip: content })
    }
  }
  for (const child of window.children) draw_window(state, state.resources.get(child), content)
}

export const cursor_in_backend = (state) =>
  state.backend?.cursorInHardware === true || state.backend?.cursorProxied === true

const draw_cursor = (state, clip) => {
  if (cursor_in_backend(state)) return
  const cursor = state.cursorImage
  if (cursor === null || cursor === undefined || state.cursorVisible === false) return
  const pointer = state.input?.pointer ?? { x: 0, y: 0 }
  const width = cursor.width ?? state.cursor?.width ?? 0
  const height = cursor.height ?? state.cursor?.height ?? 0
  if (!(width > 0) || !(height > 0)) return
  const x = Math.round(pointer.x) - (state.cursor?.hotspotX ?? 0)
  const y = Math.round(pointer.y) - (state.cursor?.hotspotY ?? 0)
  const opts = state.cursorMask === null || state.cursorMask === undefined
    ? { clip }
    : { clip, mask: state.cursorMask, maskSrc: { x: 0, y: 0, width, height } }
  paint_image(state, state.backend.scanoutImage, cursor, { x: 0, y: 0, width, height }, { x, y, width, height }, 'over', opts)
}

const wallpaper_pixmap = (state, root) => {
  const pixmap = root.backgroundState === undefined
    ? state.resources.get(root.attributes.backgroundPixmap)
    : root.backgroundSource
  return pixmap !== null && pixmap !== undefined && pixmap.type === 'pixmap' ? pixmap : null
}

const wallpaper_key = (state, root, pixmap) => [
  state.screen.width, state.screen.height, root.attributes.backgroundPixel ?? 0,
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

const paint_rect = (state, wallpaper, box) => {
  paint_image(state, state.backend.scanoutImage, wallpaper, box, box, 'src', { clip: box })
}

const compose_rects = (state, rects) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return false
  const renderer = renderer_of(state)
  const scanout = backend.scanoutImage
  const root = root_window(state)
  if (renderer === null || scanout === null || scanout === undefined || root === null || root === undefined) return false
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  const wallpaper = ensure_wallpaper(state, root, screen)
  if (wallpaper === null) return false
  for (const box of rects) {
    paint_rect(state, wallpaper, box)
    for (const child of root.children) draw_window(state, state.resources.get(child), box)
    draw_cursor(state, box)
  }
  return true
}

export const compose = (state) => {
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  return compose_rects(state, [screen])
}

export const compose_damage = (state, rects) =>
  rects.length === 0 ? false : compose_rects(state, rects)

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
    else lists[other] = [...lists[other], ...rects]
  }
}

export const compose_and_present = async (state, rects) => {
  if (!compose_damage(state, rects)) return new Error('dominux: composition is unavailable')
  const renderer = renderer_of(state)
  const backend = state.backend
  const index = free_export(backend)
  if (index !== null) backend.primeBack = index
  const target = index === null ? null : backend.exportImages[index]
  const missed = index === null ? [] : missed_for(backend, index)
  if (target !== null) renderer.transfer(backend.scanoutImage, target, [...missed, ...rects])
  const flushed = await Promise.resolve(renderer.flush({ wait: false })).catch(the_error)
  if (flushed instanceof Error) return flushed
  if (index !== null) record_missed(backend, index, rects)
  const present = state.backend.presentScanout
  return typeof present === 'function' ? present(state, rects) : null
}
