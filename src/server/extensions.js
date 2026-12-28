import { install_extensions as install, query_extension as query } from 'rt:x11/server/extensions.js'
import { MODULES } from '../ext/index.js'
const OWNS_DRM_NODE = (state) => state.config.nested !== true
const GATE = new Map([['GLX', OWNS_DRM_NODE], ['DRI3', OWNS_DRM_NODE]])
export const advertised = (state, name) => GATE.get(name)?.(state) ?? true
export const install_extensions = (state) => install(state, { modules: MODULES, advertised })
export const query_extension = (state, name) => query(state, name)
