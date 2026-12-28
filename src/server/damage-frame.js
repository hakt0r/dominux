// damage-frame — the compositor's screen-space dirty set. Protocol damage is
// generic (rt:x11/server/damage.js); turning it into rectangles a frame must
// recompose needs the backend's cursor and scene bookkeeping.

import { rect, extents, intersect_rect } from 'rt:x11/server/regions.js'
import { absolute_position } from 'rt:x11/server/windows.js'
import { take_pending } from 'rt:x11/server/damage.js'
import { trace } from './trace.js'

const MAX_COALESCE_INPUT = 512
const MAX_COALESCE_RECTS = 256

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

// A client may paint into the pixmap a window shows (a present source, a tiled
// background, a border) rather than into the window itself. That damage names
// the pixmap, so the screen box has to come from the windows displaying it.
const viewers = (state) => {
  const owners = new Map()
  for (const record of state.resources.values()) {
    if (record.type !== 'window' || record.mapped !== true) continue
    for (const id of [record.attributes?.backgroundPixmap, record.attributes?.borderPixmap, record.presentSource?.pixmap?.id]) {
      if (!(id > 0)) continue
      const list = owners.get(id)
      if (list === undefined) owners.set(id, [record])
      else if (!list.includes(record)) list.push(record)
    }
  }
  return owners
}

const pending_boxes = (state) => {
  const boxes = []
  const wallpaper = wallpapered(state)
  let owners = null
  const viewers_of = (id) => {
    if (owners === null) owners = viewers(state)
    return owners.get(id) ?? []
  }
  for (const entry of take_pending(state)) {
    const drawable = state.resources.get(entry.drawable)
    const window = drawable !== undefined && drawable !== null && drawable.type === 'window'
    trace('damage/pending', () => ({
      drawable: entry.drawable, type: drawable?.type ?? null, window, painted: drawable?.painted ?? null,
      x: entry.x, y: entry.y, width: entry.width, height: entry.height,
    }))
    if (window) {
      const origin = absolute_position(state, drawable)
      boxes.push(rect(entry.x + origin.x, entry.y + origin.y, entry.width, entry.height))
      continue
    }
    if (entry.drawable === wallpaper) {
      state.backend.wallpaperDirty = true
      boxes.push(screen_box(state))
      continue
    }
    if (drawable?.type !== 'pixmap') continue
    for (const record of viewers_of(entry.drawable)) boxes.push(window_box(state, record))
  }
  return boxes
}

const scene_boxes = (state, out) => {
  const root = state.resources.get(state.screen.root)
  let count = 0
  const visit = (window) => {
    if (window === undefined || window === null || window.mapped !== true) return
    const origin = absolute_position(state, window)
    const border = window.borderWidth
    const slot = out[count] ?? (out[count] = { id: 0, box: rect(0, 0, 0, 0) })
    slot.id = window.id
    slot.box.x = origin.x - border
    slot.box.y = origin.y - border
    slot.box.width = window.width + border * 2
    slot.box.height = window.height + border * 2
    count += 1
    for (const child of window.children) visit(state.resources.get(child))
  }
  if (root !== undefined && root !== null) for (const child of root.children) visit(state.resources.get(child))
  out.length = count
  return out
}

const same_box = (left, right) =>
  left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height

// The scene snapshot arrays alternate, so a tick rewrites slots it already owns
// instead of allocating one record per mapped window per frame.
const scene_delta = (previous, current, boxes) => {
  if (previous.length !== current.length) return append_scene(previous, current, boxes)
  for (let index = 0; index < current.length; index++) {
    if (previous[index].id !== current[index].id) return append_scene(previous, current, boxes)
    if (same_box(previous[index].box, current[index].box)) continue
    boxes.push(previous[index].box, current[index].box)
  }
  return null
}

const append_scene = (previous, current, boxes) => {
  for (const entry of previous) boxes.push(entry.box)
  for (const entry of current) boxes.push(entry.box)
  return null
}

const pointer_at = (state) => {
  const pointer = state.input?.pointer
  return pointer === undefined || pointer === null ? null : { x: Math.round(pointer.x), y: Math.round(pointer.y) }
}

const cursor_pairs = (state) => {
  const masters = state.input?.masters
  if (masters instanceof Map && masters.size > 0) return [...masters.values()]
  return [null]
}

const cursor_view_of = (state, pair) => {
  const core_id = state.input?.core?.pointer ?? 2
  if (pair === null || pair === undefined || pair.pointerId === core_id) {
    return {
      id: core_id,
      core: true,
      image: state.cursorImage,
      meta: state.cursor ?? {},
      pointer: state.input?.pointer,
      visible: state.cursorHidden !== true && state.cursorVisible !== false,
      lastBox: state.input?.masters?.get(core_id)?.cursor?.lastBox ?? null,
      set_last: (box) => {
        if (state.input?.masters instanceof Map) state.input.masters.get(core_id).cursor.lastBox = box
        state.backend.cursorBox = box
      },
    }
  }
  const cursor = pair.cursor ?? {}
  return {
    id: pair.pointerId,
    core: false,
    image: cursor.imageHandle,
    meta: cursor.image ?? {},
    pointer: pair.pointer,
    visible: state.cursorHidden !== true && cursor.visible !== false,
    lastBox: cursor.lastBox ?? null,
    set_last: (box) => { cursor.lastBox = box },
  }
}

const cursor_box = (view) => {
  const point = { x: Math.round(view.pointer?.x ?? 0), y: Math.round(view.pointer?.y ?? 0) }
  return rect(
    point.x - (view.meta.hotspotX ?? 0),
    point.y - (view.meta.hotspotY ?? 0),
    view.image?.width ?? view.meta.width ?? 0,
    view.image?.height ?? view.meta.height ?? 0,
  )
}

const cursor_drawn = (state, backend, view) => {
  if (view.image === null || view.image === undefined || !(view.image.width > 0) || !(view.image.height > 0)) return false
  if (view.visible !== true) return false
  if (backend.cursorProxied === true) return false
  if (backend.cursorInHardware === true) {
    const owner = backend.cursorOwner ?? state.input?.core?.pointer ?? 2
    if (view.id === owner) return false
  }
  return true
}

// The erase rectangle must be the box the compositor painted last frame, not one
// derived from the current sprite: the shape, hotspot, size or visibility may all
// have changed since. Chasing only pointer motion left the old sprite on screen.
const cursor_boxes = (state) => {
  const backend = state.backend
  const core_point = pointer_at(state)
  if (core_point !== null) backend.cursorAt = core_point
  const boxes = []
  for (const pair of cursor_pairs(state)) {
    const view = cursor_view_of(state, pair)
    if (view.pointer === null || view.pointer === undefined) continue
    const drawn = view.lastBox ?? null
    if (cursor_drawn(state, backend, view) !== true) {
      view.set_last(null)
      if (drawn !== null) boxes.push(drawn)
      continue
    }
    const current = cursor_box(view)
    if (drawn !== null && same_box(drawn, current)) continue
    view.set_last(current)
    if (drawn === null) boxes.push(current)
    else boxes.push(drawn, current)
  }
  return boxes
}

const clamped_box = (state, box) => {
  const x = Math.max(0, Math.floor(box.x))
  const y = Math.max(0, Math.floor(box.y))
  const right = Math.min(state.screen.width, Math.ceil(box.x + box.width))
  const bottom = Math.min(state.screen.height, Math.ceil(box.y + box.height))
  return right > x && bottom > y ? rect(x, y, right - x, bottom - y) : null
}

const rect_key = (box) => `${box.x},${box.y},${box.width},${box.height}`

const deduped = (rects) => {
  const seen = new Set()
  const boxes = []
  for (const box of rects) {
    if (!(box.width > 0) || !(box.height > 0)) continue
    const key = rect_key(box)
    if (seen.has(key)) continue
    seen.add(key)
    boxes.push(box)
  }
  return boxes
}

const columns = (rects) => {
  const values = new Set()
  for (const box of rects) {
    values.add(box.x)
    values.add(box.x + box.width)
  }
  return [...values].sort((left, right) => left - right)
}

const bands = (rects, left, right) => {
  const spans = []
  for (const box of rects) {
    if (box.x <= left && box.x + box.width >= right) spans.push([box.y, box.y + box.height])
  }
  spans.sort((first, second) => first[0] - second[0])
  const merged = []
  for (const span of spans) {
    const last = merged[merged.length - 1]
    if (last !== undefined && span[0] <= last[1]) {
      if (span[1] > last[1]) last[1] = span[1]
      continue
    }
    merged.push([span[0], span[1]])
  }
  return merged
}

const slabs = (rects) => {
  const xs = columns(rects)
  const out = []
  for (let index = 0; index + 1 < xs.length; index++) {
    const left = xs[index]
    const right = xs[index + 1]
    out.push({ left, right, bands: bands(rects, left, right) })
  }
  return out
}

const same_bands = (left, right) =>
  left.length === right.length &&
  left.every((band, index) => band[0] === right[index][0] && band[1] === right[index][1])

const runs = (slabs) => {
  const out = []
  for (const slab of slabs) {
    const last = out[out.length - 1]
    if (last !== undefined && last.right === slab.left && same_bands(last.bands, slab.bands)) {
      last.right = slab.right
      continue
    }
    out.push({ left: slab.left, right: slab.right, bands: slab.bands })
  }
  return out
}

const from_runs = (runs) =>
  runs.flatMap((run) => run.bands.map(([top, bottom]) => rect(run.left, top, run.right - run.left, bottom - top)))

const union_rect = (left, right) => {
  if (left.x === right.x && left.width === right.width &&
      (left.y + left.height === right.y || right.y + right.height === left.y)) {
    return rect(left.x, Math.min(left.y, right.y), left.width, left.height + right.height)
  }
  if (left.y === right.y && left.height === right.height &&
      (left.x + left.width === right.x || right.x + right.width === left.x)) {
    return rect(Math.min(left.x, right.x), left.y, left.width + right.width, left.height)
  }
  return null
}

// The scanline splits along every edge; joining the strips that form a rectangle
// again keeps a burst of overlapping damage from multiplying the draw count.
const compacted = (rects) => {
  const out = [...rects]
  for (let pass = 0; pass < 16; pass++) {
    let merged = false
    for (let first = 0; first < out.length && !merged; first++) {
      for (let second = first + 1; second < out.length && !merged; second++) {
        const union = union_rect(out[first], out[second])
        if (union === null) continue
        out[first] = union
        out.splice(second, 1)
        merged = true
      }
    }
    if (!merged) return out
  }
  return out
}

const bounded = (rects, bounds) =>
  bounds === null ? rects : rects.map((box) => intersect_rect(box, bounds)).filter((box) => box !== null)

/**
 * The same pixels as `rects`, as non-overlapping rectangles: overlapping and
 * edge-adjacent boxes are merged, duplicates and contained boxes disappear.
 * Bounded so a backlog frame cannot turn the scanline into unbounded work; past
 * the bound the extents are correct, just less tight.
 */
export const coalesce_rects = (rects, bounds = null) => {
  if (rects.length === 0) return []
  if (rects.length === 1) {
    const only = bounds === null ? rects[0] : intersect_rect(rects[0], bounds)
    return only === null || !(only.width > 0) || !(only.height > 0) ? [] : [only]
  }
  const kept = deduped(bounded(rects, bounds))
  if (kept.length <= 1) return kept
  if (kept.length > MAX_COALESCE_INPUT) {
    const box = extents(kept)
    return box === null ? [] : [box]
  }
  const merged = compacted(from_runs(runs(slabs(kept))))
  if (merged.length <= MAX_COALESCE_RECTS) return merged
  const box = extents(kept)
  return box === null ? [] : [box]
}

/**
 * The screen-space rectangles a frame must recompose: pending protocol damage,
 * window geometry changes and cursor motion. Consumes `state.pendingDamage`.
 */
export const take_screen_damage = (state) => {
  const backend = state.backend
  const boxes = []
  for (const box of backend.residualDamage ?? []) boxes.push(box)
  backend.residualDamage = []
  for (const box of pending_boxes(state)) boxes.push(box)
  const current = scene_boxes(state, backend.sceneScratch ?? [])
  const previous = backend.sceneBoxes ?? null
  if (previous !== null) scene_delta(previous, current, boxes)
  backend.sceneScratch = previous
  backend.sceneBoxes = current
  for (const box of cursor_boxes(state)) boxes.push(box)
  const clamped = []
  for (const box of boxes) {
    const clipped = clamped_box(state, box)
    if (clipped !== null) clamped.push(clipped)
  }
  const screen = coalesce_rects(clamped, screen_box(state))
  trace('damage/screen', () => ({ boxes: screen }))
  return screen
}

/** Keep a frame's damage for the next tick when composition or presentation fails. */
export const carry_damage = (state, rects) => {
  state.backend.residualDamage = [...(state.backend.residualDamage ?? []), ...rects]
}
