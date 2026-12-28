import { intersect, intersect_rect, subtract_rect } from 'rt:x11/server/regions.js'
import { absolute_position, root_window } from 'rt:x11/server/windows.js'
import { render_shape, render_shaped } from 'rt:x11/server/shapes.js'
import { drawable_image } from '../server/drawables.js'
import { source_image } from '../server/present-source.js'
import { fill, image as paint_image } from '../server/render_ops.js'
import { window_opaque } from './scanout.js'
const INPUT_ONLY = 2, MAX_CLIP_RECTS = 8
export const to_physical = (state, rect) => state.view?.active === true ? state.view.rect(rect) : rect
export const physical_rects = (state, rects) =>
  state.view?.active === true ? rects.map((box) => state.view.rect(box)) : rects
export const box_of = (state, window) => {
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
const border_pixmap = (state, window) => {
  const id = window.attributes.borderPixmap
  if (!(id > 1)) return null
  const pixmap = state.resources.get(id)
  if (pixmap == null || pixmap.type !== 'pixmap') return null
  return pixmap
}
const clip_rects = (clip) => Array.isArray(clip) ? clip : [clip]
const draw_border_tiles = (state, destination, pixmap, image, edge, clip) => {
  const tileWidth = pixmap.width
  const tileHeight = pixmap.height
  if (!(tileWidth > 0) || !(tileHeight > 0)) return
  const columns = Math.ceil(edge.width / tileWidth), rows = Math.ceil(edge.height / tileHeight)
  if (columns * rows > BORDER_TILE_LIMIT) return
  const src = { x: 0, y: 0, width: tileWidth, height: tileHeight }, physicalClip = to_physical(state, clip)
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
  const pixmap = border_pixmap(state, window), image = pixmap === null ? null : drawable_image(state, pixmap)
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
const cut = (rects, box) => rects.flatMap((part) => subtract_rect(part, box))
export const uncovered = (rects, occluders) => {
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
const content_image = (state, window) => {
  const source = source_image(window)
  if (source !== null) return source
  return window.painted === true ? drawable_image(state, window) : null
}
const shape_clipped = (state, window) => {
  for (let current = window; current != null;) {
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
export const scene_windows = (state) => {
  const order = []
  const visit = (window) => {
    if (window == null) return
    if (window.mapped !== true || window.class === INPUT_ONLY) return
    if (!(window.width > 0) || !(window.height > 0)) return
    order.push(window)
    for (const child of window.children) visit(state.resources.get(child))
  }
  const root = root_window(state)
  if (root != null) { for (const child of root.children) visit(state.resources.get(child)) }
  return order
}
export const scene_of = (state) => {
  const order = scene_windows(state)
  return { rank: new Map(order.map((window, index) => [window, index])), occluders: occluders_of(state, order) }
}
const clip_list = (clip) => Array.isArray(clip) ? clip : [clip]
const shape_clips = (window, box) => {
  const shape = render_shape(window)
  if (shape === null) return null
  return shape.map((part) => ({ x: box.x + part.x, y: box.y + part.y, width: part.width, height: part.height }))
}
export const draw_window = (state, destination, window, parentClip, scene) => {
  if (window == null) return
  if (window.mapped !== true || window.class === INPUT_ONLY) return
  if (!(window.width > 0) || !(window.height > 0)) return
  const box = box_of(state, window), outer = outer_of(window, box)
  const clips = clip_list(parentClip).map((part) => intersect_rect(outer, part)).filter((part) => part !== null)
  if (clips.length === 0) return
  const contentClips = clips.map((part) => intersect_rect(box, part)).filter((part) => part !== null)
  if (contentClips.length === 0) return
  const shape = shape_clips(window, box), childClip = shape === null ? contentClips : intersect(contentClips, shape)
  const visible = uncovered(clips, occluders_above(scene.occluders, scene.rank.get(window) ?? -1))
  const drawn = shape === null ? visible : intersect(visible, shape)
  if (drawn.length > 0) draw_content(state, destination, window, box, drawn)
  if (childClip.length === 0) return
  for (const child of window.children) draw_window(state, destination, state.resources.get(child), childClip, scene)
}
const draw_content = (state, destination, window, box, visible) => {
  draw_border(state, destination, window, box, visible)
  const physicalBox = to_physical(state, box), physicalClip = physical_rects(state, visible)
  const image = content_image(state, window)
  if (image === null) {
    if (window.painted === true && window.attributes.backgroundNone !== true) {
      fill(state, destination, physicalBox, window.attributes.backgroundPixel, 'src', physicalClip)
    }
    return
  }
  const opaque = is_opaque(state, window, image)
  paint_image(
    state,
    destination,
    image,
    { x: 0, y: 0, width: window.width, height: window.height },
    physicalBox,
    opaque ? 'src' : 'over',
    { clip: physicalClip, opaque },
  )
}
