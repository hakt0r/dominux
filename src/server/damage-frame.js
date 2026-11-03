// damage-frame — the compositor's screen-space dirty set. Protocol damage is
// generic (rt:x11/server/damage.js); turning it into rectangles a frame must
// recompose needs the backend's cursor and scene bookkeeping.

import { rect, intersect, extents } from 'rt:x11/server/regions.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import { take_pending } from 'rt:x11/server/damage.js'

const COALESCE_LIMIT = 16

const screen_box = (state) => rect(0, 0, state.screen.width, state.screen.height)

const window_box = (state, window) => {
  const origin = absolute_position(state, window)
  const border = window.borderWidth
  return rect(origin.x - border, origin.y - border, window.width + border * 2, window.height + border * 2)
}

const wallpapered = (state) => {
  const root = state.resources.get(state.screen.root)
  if (root === undefined || root === null) return 0
  return root.backgroundState === undefined ? root.attributes.backgroundPixmap : root.backgroundSource?.id ?? 0
}

const pending_boxes = (state) => {
  const boxes = []
  const wallpaper = wallpapered(state)
  for (const entry of take_pending(state)) {
    const drawable = state.resources.get(entry.drawable)
    if (drawable !== undefined && drawable !== null && drawable.type === 'window') {
      const origin = absolute_position(state, drawable)
      boxes.push(rect(entry.x + origin.x, entry.y + origin.y, entry.width, entry.height))
      continue
    }
    if (entry.drawable === wallpaper) {
      state.backend.wallpaperDirty = true
      boxes.push(screen_box(state))
    }
  }
  return boxes
}

const scene_boxes = (state) => {
  const root = state.resources.get(state.screen.root)
  const boxes = []
  const visit = (window) => {
    if (window === undefined || window === null || window.mapped !== true) return
    boxes.push({ id: window.id, box: window_box(state, window) })
    for (const child of window.children) visit(state.resources.get(child))
  }
  if (root !== undefined && root !== null) for (const child of root.children) visit(state.resources.get(child))
  return boxes
}

const same_box = (left, right) =>
  left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height

const scene_delta = (previous, current) => {
  const reordered = previous.length !== current.length ||
    previous.some((entry, index) => entry.id !== current[index].id)
  if (reordered) return [...previous.map((entry) => entry.box), ...current.map((entry) => entry.box)]
  const boxes = []
  for (let index = 0; index < current.length; index++) {
    if (same_box(previous[index].box, current[index].box)) continue
    boxes.push(previous[index].box, current[index].box)
  }
  return boxes
}

const pointer_at = (state) => {
  const pointer = state.input?.pointer
  return pointer === undefined || pointer === null ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) }
}

const cursor_box = (state, point) => {
  const cursor = state.cursor ?? {}
  return rect(
    point.x - (cursor.hotspotX ?? 0),
    point.y - (cursor.hotspotY ?? 0),
    state.cursorImage?.width ?? cursor.width ?? 0,
    state.cursorImage?.height ?? cursor.height ?? 0,
  )
}

const cursor_drawn = (state, backend) => {
  const image = state.cursorImage
  return image !== null && image !== undefined && image.width > 0 && image.height > 0 &&
    state.cursorVisible !== false && backend.cursorInHardware !== true && backend.cursorProxied !== true
}

// The erase rectangle must be the box the compositor painted last frame, not one
// derived from the current sprite: the shape, hotspot, size or visibility may all
// have changed since. Chasing only pointer motion left the old sprite on screen.
const cursor_boxes = (state) => {
  const backend = state.backend
  const point = pointer_at(state)
  if (point === null) return []
  backend.cursorAt = point
  const drawn = backend.cursorBox ?? null
  if (cursor_drawn(state, backend) !== true) {
    backend.cursorBox = null
    return drawn === null ? [] : [drawn]
  }
  const current = cursor_box(state, point)
  if (drawn !== null && same_box(drawn, current)) return []
  backend.cursorBox = current
  return drawn === null ? [current] : [drawn, current]
}

const clamped_box = (state, box) => {
  const x = Math.max(0, Math.floor(box.x))
  const y = Math.max(0, Math.floor(box.y))
  const right = Math.min(state.screen.width, Math.ceil(box.x + box.width))
  const bottom = Math.min(state.screen.height, Math.ceil(box.y + box.height))
  return right > x && bottom > y ? rect(x, y, right - x, bottom - y) : null
}

const coalesced = (rects) => {
  if (rects.length <= COALESCE_LIMIT) return rects
  const box = extents(rects)
  return box === null ? [] : [box]
}

/**
 * The screen-space rectangles a frame must recompose: pending protocol damage,
 * window geometry changes and cursor motion. Consumes `state.pendingDamage`.
 */
export const take_screen_damage = (state) => {
  const residual = state.backend.residualDamage ?? []
  state.backend.residualDamage = []
  const boxes = [...residual, ...pending_boxes(state)]
  const current = scene_boxes(state)
  const previous = state.backend.sceneBoxes ?? null
  if (previous !== null) boxes.push(...scene_delta(previous, current))
  state.backend.sceneBoxes = current
  boxes.push(...cursor_boxes(state))
  const clamped = boxes.map((box) => clamped_box(state, box)).filter((box) => box !== null)
  return coalesced(clamped)
}

/** Keep a frame's damage for the next tick when composition or presentation fails. */
export const carry_damage = (state, rects) => {
  state.backend.residualDamage = [...(state.backend.residualDamage ?? []), ...rects]
}
