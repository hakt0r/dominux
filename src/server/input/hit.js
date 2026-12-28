// input/hit — pointer hit testing on the window tree and logical/physical
// coordinate mapping shared by pointer and cursor code.

import { input_contains } from 'rt:x11/server/shapes.js'
import { pointer_of } from './state.js'

export const to_logical = (state, x, y) =>
  state.view?.active === true ? state.view.toLogical(x, y) : { x, y }

export const to_physical = (state, x, y) =>
  state.view?.active === true ? state.view.toPhysical(x, y) : { x, y }

const deepest_at = (state, window, x, y) => {
  if (window === undefined || window === null) return null
  for (let i = window.children.length - 1; i >= 0; i--) {
    const child = state.resources.get(window.children[i])
    if (child === undefined || !child.mapped) continue
    const border = child.borderWidth ?? 0
    const left = child.x + border
    const top = child.y + border
    if (x < left || y < top || x >= left + child.width || y >= top + child.height) continue
    if (!input_contains(child, x - left, y - top)) continue
    return deepest_at(state, child, x - left, y - top) ?? child
  }
  return window
}

export const pointer_window = (state, master = null) => {
  const root = state.resources.get(state.screen.root)
  if (root === undefined || root === null) return null
  const pointer = pointer_of(state, master) ?? state.input.pointer
  const point = to_logical(state, pointer.x, pointer.y)
  return deepest_at(state, root, point.x, point.y) ?? root
}
