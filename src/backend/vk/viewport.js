import { write_layout } from '../vkbase.js'
export const VIEWPORT = Object.freeze({ size: 24, x: 0, y: 4, width: 8, height: 12, minDepth: 16, maxDepth: 20 })
export const RECT2D = Object.freeze({ size: 16, x: 0, y: 4, width: 8, height: 12 })
export const write_viewport = (ptr, info) =>
  write_layout(ptr, VIEWPORT, [
    ['f32', 'x', info.x],
    ['f32', 'y', info.y],
    ['f32', 'width', info.width],
    ['f32', 'height', info.height],
    ['f32', 'minDepth', 0],
    ['f32', 'maxDepth', 1],
  ])
export const write_rect2d = (ptr, info) =>
  write_layout(ptr, RECT2D, [['i32', 'x', info.x], ['i32', 'y', info.y], ['u32', 'width', info.width], [
    'u32',
    'height',
    info.height,
  ]])
