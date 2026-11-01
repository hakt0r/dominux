// damage — per-drawable damage accumulation and the compositor's dirty set.

import { rect, intersect, extents } from './regions.js'
import { absolute_position } from './windows.js'

const COALESCE_LIMIT = 16

export const create_damage = (state, client, id, drawable) => {
  const record = { type: 'damage', id, owner: client.id, drawable, rects: [], level: 0, notify: true }
  state.damage.set(id, record)
  state.resources.set(id, record)
  record.add = (box) => add_damage(record, box)
  return record
}

export const destroy_damage = (state, id) => {
  state.damage.delete(id)
  state.resources.delete(id)
}

export const add_damage = (record, box) => {
  if (!record || box === null) return
  record.rects.push(box)
}

export const subtract_damage = (record, boxes) => {
  if (!record) return
  let current = record.rects
  for (const cut of boxes) {
    current = current.flatMap((piece) => {
      const x = Math.max(piece.x, cut.x)
      const y = Math.max(piece.y, cut.y)
      const right = Math.min(piece.x + piece.width, cut.x + cut.width)
      const bottom = Math.min(piece.y + piece.height, cut.y + cut.height)
      if (right <= x || bottom <= y) return [piece]
      const out = []
      if (y > piece.y) out.push({ x: piece.x, y: piece.y, width: piece.width, height: y - piece.y })
      if (bottom < piece.y + piece.height) out.push({ x: piece.x, y: bottom, width: piece.width, height: piece.y + piece.height - bottom })
      if (x > piece.x) out.push({ x: piece.x, y, width: x - piece.x, height: bottom - y })
      if (right < piece.x + piece.width) out.push({ x: right, y, width: piece.x + piece.width - right, height: bottom - y })
      return out
    })
  }
  record.rects = current
}

/**
 * Record drawing into `drawable` for every damage object attached to it, and
 * hand the rectangle to the compositor.
 */
export const mark_damage = (state, drawableId, x, y, width, height) => {
  if (width <= 0 || height <= 0) return
  const box = { x, y, width, height }
  if (state.drawableBounds !== undefined) {
    const bounds = state.drawableBounds(drawableId)
    if (bounds !== null) {
      const clipped = intersect([box], [bounds])[0]
      if (clipped === undefined) return
      box.x = clipped.x
      box.y = clipped.y
      box.width = clipped.width
      box.height = clipped.height
    }
  }
  for (const record of state.damage.values()) {
    if (record.drawable === drawableId) add_damage(record, box)
  }
  state.pendingDamage.push({ drawable: drawableId, ...box })
  state.flushRequested = true
}

export const take_pending = (state) => {
  const pending = state.pendingDamage
  state.pendingDamage = []
  return pending
}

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

const cursor_box = (cursor, point) => rect(
  point.x - (cursor.hotspotX ?? 0),
  point.y - (cursor.hotspotY ?? 0),
  cursor.width ?? 0,
  cursor.height ?? 0,
)

// The pointer's old and new positions both need repainting: the old one to erase
// the sprite, the new one to draw it.
const cursor_boxes = (state) => {
  const backend = state.backend
  const point = pointer_at(state)
  if (point === null) return []
  const previous = backend.cursorAt ?? null
  if (previous !== null && previous.x === point.x && previous.y === point.y) return []
  backend.cursorAt = point
  if (backend.cursorInHardware === true || backend.cursorProxied === true) return []
  if (state.cursorVisible === false || state.cursor === undefined || state.cursor === null) return []
  const current = cursor_box(state.cursor, point)
  return previous === null ? [current] : [cursor_box(state.cursor, previous), current]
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
