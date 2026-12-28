// roles — surface role transitions shared by xdg, popup and subsurface paths.

import { destroy_entry_window } from './window.js'

const clear_role_state = (entry) => {
  entry.configureKey = null
  entry.parentSurface = null
  entry.hints = {}
  entry.geometry = null
  entry.grab = null
  return null
}

export const enter_subsurface = (state, entry, parent) => {
  destroy_entry_window(state, entry)
  entry.kind = 'subsurface'
  entry.parent = parent.id
  entry.toplevel = false
  entry.promoted = false
  entry.closed = false
  entry.shown = false
  entry.decorated = false
  entry.cursor = false
  entry.hotspot = null
  entry.x = 0
  entry.y = 0
  clear_role_state(entry)
  return null
}

export const place_subsurface = (entry, x, y) => {
  entry.x = x
  entry.y = y
  return null
}

export const enter_toplevel = (entry) => {
  entry.kind = 'toplevel'
  entry.toplevel = true
  entry.parent = null
  entry.promoted = false
  entry.closed = false
  entry.shown = false
  entry.decorated = false
  entry.cursor = false
  entry.hotspot = null
  entry.size = null
  clear_role_state(entry)
  return null
}

export const enter_input_popup = (entry) => {
  entry.kind = 'input_popup'
  entry.toplevel = false
  entry.promoted = false
  entry.closed = false
  entry.shown = false
  entry.decorated = false
  entry.cursor = false
  entry.hotspot = null
  entry.parent = null
  entry.size = null
  clear_role_state(entry)
  return null
}

export const enter_popup = (entry, parent, x, y) => {
  entry.kind = 'popup'
  entry.parent = parent.id
  entry.toplevel = false
  entry.promoted = false
  entry.closed = false
  entry.shown = false
  entry.decorated = false
  entry.cursor = false
  entry.hotspot = null
  entry.x = x
  entry.y = y
  entry.size = null
  clear_role_state(entry)
  return null
}
