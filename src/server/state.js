// state — dominux's server state: the generic rt:x11/server record plus the
// compositor, input and cursor hooks dominux supplies.

import { create_state as create_server_state } from 'rt:x11/server/state.js'
import { create_hooks } from './hooks.js'

export {
  depth_of_visual,
  PIXMAP_FORMATS,
  ROOT_COLORMAP,
  ROOT_VISUAL,
  ROOT_WINDOW,
  screen_setup,
  tick_time,
} from 'rt:x11/server/state.js'

export const create_state = (options = {}) =>
  create_server_state({ ...options, hooks: create_hooks(options.hooks) })
