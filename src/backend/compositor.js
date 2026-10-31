// compositor — stacks mapped windows onto the scanout image through render_ops.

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
  const image = drawable_image(state, window)
  if (image === null) {
    fill(state, state.backend.scanoutImage, box, window.attributes.backgroundPixel, 'src', content)
  } else {
    paint_image(state, state.backend.scanoutImage, image, { x: 0, y: 0, width: window.width, height: window.height },
      { x: box.x, y: box.y, width: box.width, height: box.height }, 'over', { clip: content })
  }
  for (const child of window.children) draw_window(state, state.resources.get(child), content)
}

export const cursor_in_backend = (state) =>
  state.backend?.cursorInHardware === true || state.backend?.cursorProxied === true

const draw_cursor = (state) => {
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
    ? {}
    : { mask: state.cursorMask, maskSrc: { x: 0, y: 0, width, height } }
  paint_image(state, state.backend.scanoutImage, cursor, { x: 0, y: 0, width, height }, { x, y, width, height }, 'over', opts)
}

const draw_root_background = (state, root, screen) => {
  const pixmap = root.backgroundState === undefined
    ? state.resources.get(root.attributes.backgroundPixmap)
    : root.backgroundSource
  if (pixmap === null || pixmap === undefined || pixmap.type !== 'pixmap') return
  tile_pixmap(state, state.backend.scanoutImage, pixmap, screen, 'src', screen, SCREEN_TILE_LIMIT)
}

export const compose = (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return false
  const renderer = renderer_of(state)
  const scanout = backend.scanoutImage
  const root = root_window(state)
  if (renderer === null || scanout === null || scanout === undefined || root === null || root === undefined) return false
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  renderer.queue({ kind: 'clear', target: scanout, color: to_color(root.attributes.backgroundPixel ?? 0) })
  draw_root_background(state, root, screen)
  for (const child of root.children) draw_window(state, state.resources.get(child), screen)
  draw_cursor(state)
  return true
}

export const compose_and_present = async (state) => {
  if (!compose(state)) return null
  const renderer = renderer_of(state)
  if (state.backend.exportImage !== null && state.backend.exportImage !== undefined) {
    renderer.transfer(state.backend.scanoutImage, state.backend.exportImage)
  }
  const flushed = await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
  if (flushed instanceof Error) return flushed
  const present = state.backend.presentScanout
  return typeof present === 'function' ? present(state) : null
}
