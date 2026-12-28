import { default_attributes, root_window } from 'rt:x11/server/windows.js'
import { set_owner } from 'rt:x11/server/selections.js'
const COMPOSITOR_SELECTION = '_NET_WM_CM_S0', COMPOSITOR_WINDOW = 0x102
export const own_compositor_selection = (state) => {
  if (state.compositorWindow !== undefined) return state.compositorWindow
  let id = COMPOSITOR_WINDOW
  while (state.resources.has(id)) id += 1
  state.resources.set(id, {
    type: 'window',
    id,
    owner: 0,
    parent: state.screen.root,
    children: [],
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    borderWidth: 0,
    depth: 24,
    class: 1,
    visual: state.screen.rootVisual,
    mapped: false,
    attributes: default_attributes(root_window(state)),
    properties: new Map(),
    redirect: null,
  })
  state.compositorWindow = id
  set_owner(state, state.atoms.intern(COMPOSITOR_SELECTION), id, state.time)
  return id
}
