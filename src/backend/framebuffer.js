// framebuffer — per-drawable dirty rectangles and the present queue shared by
// PRESENT and GLX_SwapBuffers. Self-contained so server/present.js may replace
// the queue with the same three entry points.

import { extents } from 'rt:x11/server/regions.js'

const COALESCE_LIMIT = 32

const dirty_map = (state) => {
  if (!(state.dirty instanceof Map)) state.dirty = new Map()
  return state.dirty
}

const coalesce = (rects) => {
  if (rects.length <= COALESCE_LIMIT) return rects
  const box = extents(rects)
  return box === null ? [] : [box]
}

const as_box = (damage) => ({
  x: damage.x ?? 0,
  y: damage.y ?? 0,
  width: damage.width ?? 0,
  height: damage.height ?? 0,
})

export const note_damage = (state, damage) => {
  const entries = Array.isArray(damage) ? damage : [damage]
  const dirty = dirty_map(state)
  for (const entry of entries) {
    if (entry === undefined || entry === null) continue
    const box = as_box(entry)
    if (box.width <= 0 || box.height <= 0) continue
    const drawable = entry.drawable ?? entry.drawableId ?? state.screen.root
    dirty.set(drawable, coalesce([...(dirty.get(drawable) ?? []), box]))
  }
  return dirty
}

export const dirty_for = (state, drawable) => [...(dirty_map(state).get(drawable) ?? [])]

export const clear_dirty = (state, drawable) => {
  const dirty = dirty_map(state)
  if (drawable === undefined) dirty.clear()
  else dirty.delete(drawable)
}

export const take_dirty = (state) => {
  const dirty = dirty_map(state)
  const taken = new Map(dirty)
  dirty.clear()
  return taken
}

const present_queue = (state) => {
  if (!Array.isArray(state.presentQueue)) state.presentQueue = []
  return state.presentQueue
}

export const queue_present = (state, window, pixmap, options = {}) => {
  const queue = present_queue(state)
  const id = (state.nextPresentId ?? 0) + 1
  state.nextPresentId = id
  const entry = { id, window, pixmap, options, complete: false }
  queue.push(entry)
  return entry
}

export const take_present = (state) => present_queue(state)[0] ?? null

export const complete_present = (state, entry) => {
  const queue = present_queue(state)
  const target = entry ?? queue[0] ?? null
  if (target === null) return null
  const index = queue.indexOf(target)
  if (index >= 0) queue.splice(index, 1)
  target.complete = true
  return target
}
