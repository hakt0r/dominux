// input — facade re-exporting the split input modules so existing callers
// (hooks, loop, devices, wayland and tests) stay unchanged.

export {
  add_master,
  bind_state_aliases,
  core_master,
  create_cursor_record,
  create_input,
  create_keyboard,
  create_master_pair,
  create_pointer,
  DEFAULT_REPEAT_DELAY,
  DEFAULT_REPEAT_INTERVAL,
  device_by_id,
  event_master,
  is_core_master,
  keyboard_of,
  master_for_source,
  master_of_device,
  masters_of,
  pointer_of,
  remove_master,
  resolve_master,
} from './input/state.js'

export { to_logical, to_physical } from './input/hit.js'

export {
  button,
  motion,
  pointer_window,
  scroll,
  warp,
} from './input/pointer.js'

export {
  key,
  keyboard_control,
  keyboard_mods,
  keyboard_state,
  repeat_key,
  set_focus,
  set_leds,
  set_repeat,
  state_mask,
} from './input/keyboard.js'

export { change_cursor, sync_pointer_cursor } from './input/cursor.js'

export { allow_events } from './input/allow.js'

export { BARRIER_DIRECTION, barrier_map, release_barrier, resolve_barrier_motion } from './input/barrier.js'
