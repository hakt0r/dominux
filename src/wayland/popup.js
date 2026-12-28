// popup — xdg_popup placement as an override-redirect window rooted at its parent.

import { absolute_position, raise_window } from 'rt:x11/server/windows.js'
import { drop_plane } from './dmabuf.js'
import { surface_scale_for } from './outputs.js'
import { backing_of, drop_source } from './paint.js'
import { enter_popup } from './roles.js'
import { logical_to_pixels, session_scale } from './scale.js'
import { forget_surface_focus } from './seat.js'
import { create_window_for, destroy_entry_window, map_direct } from './window.js'

const the_error = (error) => error

const popup_origin = (state, surfaces, parent) => {
  const backing = backing_of(state, surfaces, parent)
  if (backing === null) return { x: 0, y: 0 }
  const origin = absolute_position(state, backing.window)
  return { x: origin.x + backing.x, y: origin.y + backing.y }
}

const parent_scale = (state, parent) =>
  parent?.outputs instanceof Set && parent.outputs.size > 0 ? surface_scale_for(state, parent) : session_scale(state)

const popup_at = (state, surfaces, entry, parent, x, y) => {
  const origin = popup_origin(state, surfaces, parent)
  const scale = parent_scale(state, parent)
  const window = entry.window === null ? null : state.resources?.get?.(entry.window.id) ?? entry.window
  entry.x = x
  entry.y = y
  if (window === null || window === undefined) return null
  window.x = origin.x + logical_to_pixels(x, scale)
  window.y = origin.y + logical_to_pixels(y, scale)
  return window
}

export const create_popup = (state, surfaces, entry, parent, event) => {
  const window = create_window_for(state, entry)
  if (window === null) return null
  window.attributes.overrideRedirect = true
  enter_popup(entry, parent, event.c, event.d)
  popup_at(state, surfaces, entry, parent, event.c, event.d)
  raise_window(state, window)
  map_direct(state, window)
  return null
}

export const reposition_popup = (state, surfaces, entry, x, y) => {
  if (entry === undefined || entry === null) return null
  const parent = entry.parent === null || entry.parent === undefined ? null : surfaces.get(entry.parent) ?? null
  popup_at(state, surfaces, entry, parent, x, y)
  return null
}

export const finish_popup = (state, surfaces, frames, commands, entry) => {
  if (entry === undefined || entry.closed) return null
  entry.closed = true
  entry.shown = false
  if (entry.window !== null) destroy_entry_window(state, entry)
  drop_plane(state, entry)
  drop_source(state, entry)
  surfaces.delete(entry.id)
  frames.forget(entry.id)
  forget_surface_focus(state, entry.id)
  return Promise.resolve(commands.popup_done(entry.id)).catch(the_error)
}
