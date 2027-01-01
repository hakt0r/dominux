import {
  drawable_destroy,
  drawable_image,
  expose_area,
  mark_painted,
  notify_exposed,
  notify_mapped,
  scene_changed,
  window_background,
} from './drawables.js'
import {
  add_master,
  allow_events,
  button,
  change_cursor,
  create_input,
  device_by_id,
  key,
  keyboard_control,
  keyboard_mods,
  keyboard_state,
  motion,
  pointer_window,
  remove_master,
  set_focus,
  set_leds,
  set_repeat,
  state_mask,
  sync_pointer_cursor,
  warp,
} from './input.js'
import { notify_configure, notify_msc, present, queue_present, select_input } from './present.js'
import { cursor_from_pixmaps, hide_cursor, set_cursor, show_cursor } from '../backend/cursor.js'
import { randr_configure, randr_primary, randr_rescan, randr_resize } from '../backend/modeset.js'
import { sync_pointer_focus } from 'rt:x11/server/core/pointer-focus.js'
import { own_compositor_selection } from './compositor-selection.js'
import { ensure_atlas, glyph_rect, mask_image, release_glyph, upload_glyph } from '../backend/glyphs.js'
import { load_shim } from '../backend/shim.js'
import { DRM_FORMAT_MOD_LINEAR } from '../backend/drm_common.js'
import { free_gpu_image, read_gpu } from '../backend/dri3-gpu.js'
import { current_msc, vblank_ust } from '../backend/vblank.js'
import {
  copy,
  fill,
  image,
  mask,
  paint_arcs,
  paint_lines,
  paint_points,
  paint_poly,
  paint_rects,
  paint_text8,
  queue_readback,
  renderer_of,
  triangles,
} from './render_ops.js'
const outputs_of = (state) => {
  const outputs = state.backend?.outputs ?? null
  if (outputs === null) return null
  const primary = state.randrPrimary
  return primary == null || primary === 0
    ? outputs
    : outputs.map((output) => ({ ...output, primary: output.id === primary }))
}
const active_mode = (state) =>
  state.backend?.kms?.mode ??
    state.backend?.outputs?.find((output) => output.active === true)?.mode ??
    state.backend?.display?.outputs?.[0]?.mode ?? null
// Clients get the GPU dmabuf path, but a single-fd linear pixmap is the only
// layout the server can import and composite without auxiliary planes.
const dri3_modifiers = (state) => {
  const listed = state.backend?.planeModifiers
  if (listed == null || (Array.isArray(listed) && listed.length === 0)) return []
  return [DRM_FORMAT_MOD_LINEAR]
}
const render = {
  copy,
  fill,
  image,
  mask,
  paint_arcs,
  paint_lines,
  paint_points,
  paint_poly,
  paint_rects,
  paint_text8,
  queue_readback,
  renderer_of,
  triangles,
}
export const create_hooks = (overrides = {}) => ({
  create_input,
  own_selections: own_compositor_selection,
  drawables: {
    drawable_destroy,
    drawable_image,
    expose_area,
    mark_painted,
    notify_exposed,
    notify_mapped,
    scene_changed,
    window_background,
  },
  render,
  input: {
    add_master,
    allow_events,
    change_cursor,
    keyboard_control,
    pointer_window,
    remove_master,
    set_focus,
    set_leds,
    state_mask,
    sync_pointer_cursor,
    sync_pointer_focus,
    warp,
  },
  present: { notify_configure, notify_msc, present, queue_present, select_input },
  cursor: { cursor_from_pixmaps, hide_cursor, set_cursor, show_cursor },
  ext: {
    dri3: { free_gpu: free_gpu_image, load_shim, modifiers: dri3_modifiers, read_gpu },
    glyphs: { ensure_atlas, glyph_rect, mask_image, release_glyph, upload_glyph },
    input: {
      add_master,
      allow_events,
      button,
      change_cursor,
      device_by_id,
      key,
      keyboard_mods,
      keyboard_state,
      motion,
      pointer_window,
      remove_master,
      set_focus,
      set_repeat,
      sync_pointer_cursor,
      sync_pointer_focus,
      warp,
    },
    randr: {
      configure: randr_configure,
      outputs: outputs_of,
      primary: randr_primary,
      rescan: randr_rescan,
      resize: randr_resize,
    },
    shm: { load: load_shim },
    vblank: { current_msc, vblank_ust },
    vidmode: { mode: active_mode },
  },
  ...overrides,
})
