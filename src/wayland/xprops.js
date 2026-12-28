import { change_property, delete_property } from 'rt:x11/server/properties.js'
import { notify_property } from 'rt:x11/server/events.js'
export const write_property = (state, window, name, type, format, data) => {
  const atom = state.atoms.intern(name)
  change_property(state, window, atom, state.atoms.intern(type), format, data, 0)
  notify_property(state, window, atom, state.time, false)
  return data
}
export const remove_property = (state, window, name) => {
  const atom = state.atoms.intern(name)
  delete_property(window, atom)
  notify_property(state, window, atom, state.time, true)
  return null
}
