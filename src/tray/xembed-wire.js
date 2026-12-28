// xembed-wire — the XEmbed manager's raw X11 request builders. Yes/no/only
// the primitives the dock needs beyond rt:x11's core helpers: visual-bearing
// CreateWindow, ConfigureWindow with 32-bit slots and key grabs.

import { concat, i16, request, u16, u32, u8 } from 'rt:x11/wire.js'

const CREATE_WINDOW = 1
const CONFIGURE_WINDOW = 12
const SET_INPUT_FOCUS = 42
const GRAB_KEY = 33
const UNGRAB_KEY = 34
const ANY_MODIFIER = 0x8000
const REVERT_TO_PARENT = 2
const CONFIGURE = Object.freeze({ x: 1, y: 2, width: 4, height: 8, border_width: 16, sibling: 32, stack_mode: 64 })

export const set_input_focus = ({ window, time = 0, revert_to = REVERT_TO_PARENT }) =>
  request(SET_INPUT_FOCUS, revert_to, concat([u32(window), u32(time)]))

export const create_window_with_visual = ({ window, parent, x, y, width, height, background, visual, depth }) =>
  request(CREATE_WINDOW, depth, concat([
    u32(window), u32(parent), i16(x), i16(y), u16(width), u16(height), u16(0), u16(1),
    u32(visual), u32(2), u32(background),
  ]))

export const grab_key_request = (window, keycode) =>
  request(GRAB_KEY, keycode, concat([u32(window), u16(ANY_MODIFIER), u8(0), u8(1), u8(1), u8(0)]))

export const ungrab_key_request = (window, keycode) =>
  request(UNGRAB_KEY, keycode, concat([u32(window), u16(ANY_MODIFIER), u16(0)]))

export const configure_window = (window, values = {}) => {
  const fields = []
  let mask = 0
  const add = (bit, bytes) => {
    mask |= bit
    fields.push(bytes)
  }
  if (values.x !== undefined) add(CONFIGURE.x, concat([i16(values.x), u16(0)]))
  if (values.y !== undefined) add(CONFIGURE.y, concat([i16(values.y), u16(0)]))
  if (values.width !== undefined) add(CONFIGURE.width, u32(values.width))
  if (values.height !== undefined) add(CONFIGURE.height, u32(values.height))
  if (values.border_width !== undefined) add(CONFIGURE.border_width, u32(values.border_width))
  if (values.sibling !== undefined) add(CONFIGURE.sibling, u32(values.sibling))
  if (values.stack_mode !== undefined) add(CONFIGURE.stack_mode, u32(values.stack_mode))
  return request(CONFIGURE_WINDOW, 0, concat([u32(window), u16(mask), u16(0), ...fields]))
}
