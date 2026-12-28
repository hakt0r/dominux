import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../src/server/state.js'
import {
  add_master,
  allow_events,
  bind_state_aliases,
  button,
  core_master,
  create_input,
  create_master_pair,
  device_by_id,
  event_master,
  key,
  keyboard_mods,
  keyboard_of,
  master_for_source,
  master_of_device,
  masters_of,
  motion,
  pointer_of,
  pointer_window,
  remove_master,
  resolve_master,
  set_focus,
  set_leds,
  warp,
} from '../src/server/input.js'
import {
  active_keyboard,
  active_pointer,
  create_grabs,
  grab_key,
  grab_keyboard,
  grab_pointer,
  keyboard_frozen,
  passive_of,
} from 'rt:x11/server/grabs.js'
import { create_device } from '../src/backend/evdev_events.js'
import { attach_evdev, device_source } from '../src/server/devices.js'
import {
  core_master as engine_core_master,
  master_for_source as engine_master_for_source,
  master_of_device as engine_master_of_device,
  pointer_of as engine_pointer_of,
} from 'rt:x11/server/input/masters.js'

export const holder = (id = 2) => ({ id, closed: false, sequence: 7, little: true, out: [] })

export const window_record = (state, id, parent) => {
  const record = {
    type: 'window',
    id,
    owner: 2,
    parent,
    children: [],
    x: 0,
    y: 0,
    width: 64,
    height: 32,
    borderWidth: 0,
    depth: 24,
    class: 1,
    mapped: true,
    attributes: { eventMasks: new Map(), cursor: 0, dontPropagate: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(parent).children.push(id)
  return record
}
