import { absolute_position } from 'rt:x11/server/windows.js'
import { surface_scale_for } from './outputs.js'
import { session_scale } from './scale.js'
export const surfaces_of = (state) => state.waylandSurfaces ?? state.wayland?.surfaces ?? null
const window_id_of = (window) => (typeof window === 'number' ? window : window?.id ?? null)
const window_of = (
  state,
  surface,
) => (surface.window !== null && typeof surface.window === 'object'
  ? surface.window
  : state.resources?.get(surface.window) ?? null)
const geometry_of = (state, surface) => {
  if (typeof surface.x === 'number' && typeof surface.width === 'number') return surface
  const window = window_of(state, surface)
  if (window === null || window === undefined) return null
  const origin = absolute_position(state, window)
  return {
    id: surface.id,
    window: window.id,
    x: origin.x,
    y: origin.y,
    width: window.width,
    height: window.height,
    mapped: window.mapped,
    z: surface.z,
  }
}
export const surface_for_window = (state, window) => {
  const id = window_id_of(window)
  const surfaces = id === null ? null : surfaces_of(state)
  if (surfaces === null) return null
  for (const surface of surfaces.values()) {
    if (window_id_of(surface.window) === id) return geometry_of(state, surface) ?? surface
  }
  return null
}
const stack_rank = (state, surface, geometry) => {
  if (typeof surface.z === 'number') return surface.z
  const window = state.resources?.get(geometry.window)
  const parent = window == null ? null : state.resources?.get(window.parent)
  return Array.isArray(parent?.children) ? parent.children.indexOf(window.id) : 0
}
export const surface_at = (state, x, y) => {
  const surfaces = surfaces_of(state)
  if (surfaces === null) return null
  let found = null
  let found_rank = null
  for (const surface of surfaces.values()) {
    const geometry = geometry_of(state, surface)
    if (geometry === null || geometry.mapped === false) continue
    if (x < geometry.x || y < geometry.y || x >= geometry.x + geometry.width || y >= geometry.y + geometry.height) {
      continue
    }
    const rank = stack_rank(state, surface, geometry)
    if (found === null || rank >= found_rank) {
      found = geometry
      found_rank = rank
    }
  }
  return found
}
export const target_for = (state, x, y, over) => {
  if (over === undefined) return surface_at(state, x, y)
  if (over === null) return null
  const surface = surface_for_window(state, over)
  return surface === null || surface.mapped === false ? null : surface
}
export const target_scale = (state, id) => {
  const surfaces = surfaces_of(state)
  const entry = surfaces instanceof Map ? surfaces.get(id) ?? null : null
  return entry?.outputs instanceof Set && entry.outputs.size > 0
    ? surface_scale_for(state, entry)
    : session_scale(state)
}
export const forget_surface_focus = (state, id) => {
  const seat = state?.waylandSeat
  if (typeof seat?.forget_surface === 'function') seat.forget_surface(id)
  return null
}
export const inside_popup = (surfaces, popupId, surfaceId) => {
  let current = surfaces.get(surfaceId) ?? null
  for (let depth = 0; current !== null && current !== undefined && depth < 64; depth++) {
    if (current.id === popupId) return true
    current = current.parent === null || current.parent === undefined ? null : surfaces.get(current.parent) ?? null
  }
  return false
}
