// viewport — dynamic viewport and scissor records.

import { write } from '../vkbase.js'

export const VIEWPORT = Object.freeze({ size: 24, x: 0, y: 4, width: 8, height: 12, minDepth: 16, maxDepth: 20 })
export const RECT2D = Object.freeze({ size: 16, x: 0, y: 4, width: 8, height: 12 })

export const write_viewport = (ptr, info) =>
  write(ptr, VIEWPORT.size, [
    ['f32', VIEWPORT.x, info.x],
    ['f32', VIEWPORT.y, info.y],
    ['f32', VIEWPORT.width, info.width],
    ['f32', VIEWPORT.height, info.height],
    ['f32', VIEWPORT.minDepth, 0],
    ['f32', VIEWPORT.maxDepth, 1],
  ])

export const write_rect2d = (ptr, info) =>
  write(ptr, RECT2D.size, [
    ['i32', RECT2D.x, info.x],
    ['i32', RECT2D.y, info.y],
    ['u32', RECT2D.width, info.width],
    ['u32', RECT2D.height, info.height],
  ])
