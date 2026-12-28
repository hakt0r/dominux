// xdg — xdg_toplevel role state, configure delivery and window lifecycle sync.

import { drop_plane } from './dmabuf.js'
import { apply_window_action, toplevel_state_mask } from './ewmh.js'
import { surface_scale_for } from './outputs.js'
import { drop_source } from './paint.js'
import { enter_toplevel } from './roles.js'
import { logical_to_pixels, pixels_to_logical, session_scale } from './scale.js'
import { forget_surface_focus } from './seat.js'
import { configure_size } from './transform.js'
import { apply_app_id, apply_parent, apply_size_hints, create_window_for, promote } from './window.js'

const the_error = (error) => error

const hint_pixels = (value, scale) => {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? logical_to_pixels(number, scale) : null
}

export const entry_scale = (state, entry) =>
  entry?.outputs instanceof Set && entry.outputs.size > 0 ? surface_scale_for(state, entry) : session_scale(state)

export const size_hints_pixels = (state, entry, scale = entry_scale(state, entry)) => {
  const hints = entry?.hints ?? {}
  return {
    minWidth: hint_pixels(hints.minWidth, scale),
    minHeight: hint_pixels(hints.minHeight, scale),
    maxWidth: hint_pixels(hints.maxWidth, scale),
    maxHeight: hint_pixels(hints.maxHeight, scale),
  }
}

export const apply_hints = (state, entry, window = entry?.window ?? null) => {
  if (window === null || window === undefined) return null
  apply_size_hints(state, window, size_hints_pixels(state, entry))
  return null
}

export const apply_toplevel = (state, entry, app_id) => {
  enter_toplevel(entry)
  const window = create_window_for(state, entry)
  apply_app_id(state, window, app_id)
  apply_hints(state, entry, window)
  return null
}

export const apply_parent_state = (state, surfaces, entry) => {
  if (entry === null || entry === undefined || entry.window === null) return null
  const parent = entry.parentSurface === null || entry.parentSurface === undefined
    ? null
    : surfaces.get(entry.parentSurface) ?? null
  const parentWindow = parent === null || parent.window === null
    ? null
    : state.resources?.get?.(parent.window.id) ?? parent.window
  const window = state.resources?.get?.(entry.window.id) ?? entry.window
  apply_parent(state, window, parentWindow)
  return null
}

export const apply_surface_action = (state, entry, action, arg) => {
  if (entry === null || entry.window === null) return null
  const window = state.resources?.get?.(entry.window.id) ?? entry.window
  apply_window_action(state, window, action, arg)
  return null
}

const decorate = async (state, commands, entry, scale) => {
  if (entry.decorated) return
  entry.decorated = true
  await Promise.resolve(commands.decoration?.(entry.id, 1)).catch(the_error)
  if (entry.lastScale === scale) return
  entry.lastScale = scale
  await Promise.resolve(commands.surface_scale?.(entry.id, scale)).catch(the_error)
}

export const close_entry = (commands, entry) => {
  if (entry.closed) return null
  entry.closed = true
  entry.shown = false
  return Promise.resolve(commands.close_surface?.(entry.id)).catch(the_error)
}

const configure_bounds = (state, scale) => {
  const width = Number(state.screen?.width)
  const height = Number(state.screen?.height)
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 }
  return { width: pixels_to_logical(width, scale), height: pixels_to_logical(height, scale) }
}

const configure_key = (size, scale, info, bounds) =>
  `${size.width}x${size.height}@${scale}:${info.bits}:${bounds.width}x${bounds.height}`

const send_configure = async (commands, entry, size, scale, info, bounds) => {
  const key = configure_key(size, scale, info, bounds)
  if (entry.configureKey === key) return null
  entry.configureKey = key
  entry.size = size
  if (typeof commands.configure_states === 'function') {
    await Promise.resolve(commands.configure_states(entry.id, size.width, size.height,
      info.bits, bounds.width, bounds.height)).catch(the_error)
    return null
  }
  if (typeof commands.configure === 'function') {
    await Promise.resolve(commands.configure(entry.id, size.width, size.height,
      info.maximized ? 1 : 0, info.fullscreen ? 1 : 0)).catch(the_error)
  }
  return null
}

export const sync_surface = async (state, surfaces, frames, commands, fallbackScale, entry) => {
  if (entry.closed) return null
  if (entry.window === null) return null
  const window = state.resources.get(entry.window.id)
  if (window === null || window === undefined) {
    surfaces.delete(entry.id)
    frames.forget(entry.id)
    entry.window = null
    drop_plane(state, entry)
    drop_source(state, entry)
    forget_surface_focus(state, entry.id)
    const command = entry.kind === 'popup' ? commands.popup_done : commands.close_surface
    await Promise.resolve(command?.(entry.id)).catch(the_error)
    return null
  }
  promote(state, entry)
  if (!window.mapped) {
    if (entry.shown) await close_entry(commands, entry)
    return null
  }
  entry.shown = true
  if (entry.toplevel !== true) return null
  const scale = entry.outputs instanceof Set && entry.outputs.size > 0
    ? surface_scale_for(state, entry)
    : fallbackScale ?? session_scale(state)
  await decorate(state, commands, entry, scale)
  apply_parent_state(state, surfaces, entry)
  const size = configure_size(window.width, window.height, scale)
  const info = toplevel_state_mask(state, window)
  const bounds = configure_bounds(state, scale)
  await send_configure(commands, entry, size, scale, info, bounds)
  return null
}
