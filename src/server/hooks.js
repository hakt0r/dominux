// hooks — the seam between rt:x11/server's generic core handlers and dominux's
// compositor, renderer, input devices and cursor plane.

import {
  drawable_destroy,
  drawable_image,
  mark_painted,
  notify_mapped,
  window_background,
} from './drawables.js'
import {
  copy,
  fill,
  paint_arcs,
  paint_lines,
  paint_points,
  paint_poly,
  paint_rects,
  paint_text8,
  queue_readback,
  renderer_of,
} from './render_ops.js'
import {
  allow_events,
  create_input,
  keyboard_control,
  set_focus,
  set_leds,
  state_mask,
  sync_pointer_cursor,
  warp,
} from './input.js'
import { notify_configure } from './present.js'
import { cursor_from_pixmaps, set_cursor } from '../backend/cursor.js'
import { own_compositor_selection } from './compositor-selection.js'

export const create_hooks = (overrides = {}) => ({
  create_input,
  own_selections: own_compositor_selection,
  drawables: {
    drawable_destroy,
    drawable_image,
    mark_painted,
    notify_mapped,
    window_background,
  },
  render: {
    copy,
    fill,
    paint_arcs,
    paint_lines,
    paint_points,
    paint_poly,
    paint_rects,
    paint_text8,
    queue_readback,
    renderer_of,
  },
  input: {
    allow_events,
    keyboard_control,
    set_focus,
    set_leds,
    state_mask,
    sync_pointer_cursor,
    warp,
  },
  present: { notify_configure },
  cursor: { cursor_from_pixmaps, set_cursor },
  ...overrides,
})
