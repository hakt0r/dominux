// compositor — stacks mapped windows onto the scanout image through render_ops.

import { intersect_rect } from '../server/regions.js'
import { absolute_position, root_window } from '../server/windows.js'
import { drawable_image } from '../server/drawables.js'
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

const draw_border = (state, window, box, clip) => {
  const width = window.borderWidth
  if (width <= 0) return
  const pixel = window.attributes.borderPixel ?? 0
  const edges = [
    { x: box.x - width, y: box.y - width, width: box.width + width * 2, height: width },
    { x: box.x - width, y: box.y + box.height, width: box.width + width * 2, height: width },
    { x: box.x - width, y: box.y, width, height: box.height },
    { x: box.x + box.width, y: box.y, width, height: box.height },
  ]
  for (const edge of edges) fill(state, state.backend.scanoutImage, edge, pixel, 'src', clip)
}

const draw_window = (state, window, parentClip) => {
  if (window === null || window === undefined) return
  if (window.mapped !== true || window.class === INPUT_ONLY) return
  if (!(window.width > 0) || !(window.height > 0)) return
  const box = box_of(state, window)
  const clip = intersect_rect(outer_of(window, box), parentClip)
  if (clip === null) return
  draw_border(state, window, box, clip)
  const content = intersect_rect(box, clip)
  if (content === null) return
  const image = drawable_image(state, window)
  if (image === null) {
    fill(state, state.backend.scanoutImage, box, window.attributes.backgroundPixel, 'src', content)
  } else {
    paint_image(state, state.backend.scanoutImage, image, { x: 0, y: 0, width: window.width, height: window.height },
      { x: box.x, y: box.y, width: box.width, height: box.height }, 'over', { clip: content })
  }
  for (const child of window.children) draw_window(state, state.resources.get(child), content)
}

const draw_cursor = (state) => {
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

export const compose = (state) => {
  const backend = state.backend
  if (backend === null || backend === undefined) return false
  const renderer = renderer_of(state)
  const scanout = backend.scanoutImage
  const root = root_window(state)
  if (renderer === null || scanout === null || scanout === undefined || root === null || root === undefined) return false
  renderer.queue({ kind: 'clear', target: scanout, color: to_color(root.attributes.backgroundPixel ?? 0) })
  const screen = { x: 0, y: 0, width: state.screen.width, height: state.screen.height }
  for (const child of root.children) draw_window(state, state.resources.get(child), screen)
  draw_cursor(state)
  return true
}

export const compose_and_present = async (state) => {
  if (!compose(state)) return null
  const renderer = renderer_of(state)
  const flushed = await Promise.resolve(renderer.flush({ wait: true })).catch(the_error)
  if (flushed instanceof Error) return flushed
  const present = state.backend.presentScanout
  return typeof present === 'function' ? present(state) : null
}
