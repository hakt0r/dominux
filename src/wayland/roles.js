import { destroy_entry_window } from './window.js'
const reset = (entry, kind, fields = {}) => {
  Object.assign(entry, {
    kind,
    toplevel: false,
    promoted: false,
    closed: false,
    shown: false,
    decorated: false,
    cursor: false,
    hotspot: null,
    configureKey: null,
    parentSurface: null,
    hints: {},
    geometry: null,
    grab: null,
    ...fields,
  })
  return null
}
export const enter_subsurface = (state, entry, parent) => {
  destroy_entry_window(state, entry)
  return reset(entry, 'subsurface', { parent: parent.id, x: 0, y: 0 })
}
export const place_subsurface = (entry, x, y) => {
  entry.x = x
  entry.y = y
  return null
}
export const enter_toplevel = (entry) => reset(entry, 'toplevel', { toplevel: true, parent: null, size: null })
export const enter_input_popup = (entry) => reset(entry, 'input_popup', { parent: null, size: null })
export const enter_popup = (entry, parent, x, y) => reset(entry, 'popup', { parent: parent.id, x, y, size: null })
