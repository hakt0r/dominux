// extensions — install dominux's extension modules into the shared registry.

import { install_extensions as install, query_extension as query } from 'rt:x11/server/extensions.js'
import { MODULES } from '../ext/index.js'

// DRI3 hands out a render node fd and GLX direct rendering rides on it, so
// both work wherever a client can reach the GPU. Only nesting a screen inside
// another X server forwards the request to the host and hides them.
const OWNS_DRM_NODE = (state) =>
  state.config.nested !== true

const GATE = new Map([
  ['GLX', OWNS_DRM_NODE],
  ['DRI3', OWNS_DRM_NODE],
])

export const advertised = (state, name) => {
  const when = GATE.get(name)
  return when === undefined || when(state)
}

export const install_extensions = (state) =>
  install(state, { modules: MODULES, advertised })

export const query_extension = (state, name) => query(state, name)
