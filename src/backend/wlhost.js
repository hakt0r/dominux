// wlhost — the only rt:ffi door to libdominux-wl.so.1: dlopen, the symbol
// table, the event sink/queue and optional-symbol tolerance. Every failure
// degrades to null so a host without libwayland still runs X11.

import { dlopen, isPointer, pointer, pointerHandle, readMemory } from 'rt:ffi'
import { env } from 'rt:io'
import { Command } from 'rt:process'
import { EVENT_BYTES, is_known_event, parse_event } from '../wayland/events.js'

const LIBRARY = 'libdominux-wl.so.1'
export const ABI_VERSION = 2
const SINK_SIGNATURE = 'void(ptr,ptr)'
const SOCKET_BYTES = 4096
const NULL = pointer(0)
const DEV_CANDIDATES = Object.freeze([
  LIBRARY,
  'native/libdominux-wl.so.1',
  'projects/dominux/native/libdominux-wl.so.1',
])
const OPTIONAL = new Set([
  'abi', 'buffer_fd', 'popup_done', 'decoration', 'surface_scale', 'output', 'presentation_done',
  'set_keymap', 'keyboard_repeat_info', 'pointer_frame', 'pointer_axis_source',
  'pointer_axis_value120', 'pointer_axis_discrete', 'data_pump', 'events_dropped', 'event_ack',
  'configure_states', 'output_add', 'output_meta', 'output_logical', 'output_remove',
  'output_enter', 'output_leave', 'buffer_copy_rect', 'presentation_discarded',
  'presentation_sync_output', 'text_input_preedit', 'text_input_commit_string',
  'text_input_delete_surrounding', 'text_input_done', 'input_method_activate',
  'input_method_deactivate', 'input_method_surrounding_text', 'input_method_text_change_cause',
  'input_method_content_type', 'input_method_done', 'input_popup_rect',
  'idle_notification_idled', 'idle_notification_resumed', 'pointer_constraint_activate',
  'relative_motion', 'gesture_swipe_begin', 'gesture_swipe_update', 'gesture_swipe_end',
  'gesture_pinch_begin', 'gesture_pinch_update', 'gesture_pinch_end', 'gesture_hold_begin',
  'gesture_hold_end', 'touch_down', 'touch_motion', 'touch_up', 'touch_frame', 'touch_cancel',
  'seat_capabilities', 'buffer_plane_count', 'buffer_plane_info', 'dmabuf_config', 'dmabuf_device',
  'dmabuf_reset', 'dmabuf_format', 'syncobj_device',
  'primary_read', 'primary_source', 'primary_supply', 'primary_supply_begin', 'primary_supply_chunk',
  'primary_supply_end', 'primary_pump', 'primary_source_destroy',
  'data_supply_begin', 'data_supply_chunk', 'data_supply_end',
  'drag_read', 'dnd_icon', 'dnd_source_action', 'dnd_drop_performed', 'dnd_source_drop_performed',
  'dnd_finished', 'dnd_cancelled', 'dnd_target_begin', 'dnd_target_enter', 'dnd_target_motion',
  'dnd_target_leave', 'dnd_target_drop',
  'capture_session_configure', 'capture_write', 'capture_damage', 'capture_ready', 'capture_failed',
  'screencopy_buffer', 'screencopy_write', 'screencopy_damage', 'screencopy_ready', 'screencopy_failed',
  'layer_configure',
])

const SYMBOLS = Object.freeze({
  abi: ['dxwl_abi', 'i32()'],
  start: ['dxwl_start', 'i32(str)'],
  subscribe: ['dxwl_subscribe', 'i32(ptr,ptr)'],
  socket: ['dxwl_socket', 'ptr()'],
  fd: ['dxwl_fd', 'i32()'],
  dispatch: ['dxwl_dispatch', 'i32(i32)'],
  flush_clients: ['dxwl_flush', 'i32()'],
  event_ack: ['dxwl_event_ack', 'i32(i32)'],
  events_dropped: ['dxwl_events_dropped', 'i32()'],
  stop: ['dxwl_stop', 'void()'],
  configure: ['dxwl_configure', 'i32(i32,i32,i32,i32,i32)'],
  configure_states: ['dxwl_configure_states', 'i32(i32,i32,i32,i32,i32,i32)'],
  frame_done: ['dxwl_frame_done', 'i32(i32,i32,i32)'],
  release_buffer: ['dxwl_release_buffer', 'i32(i32)'],
  close_surface: ['dxwl_close_surface', 'i32(i32)'],
  buffer_copy: ['dxwl_buffer_copy', 'i32(i32,ptr,i32)'],
  buffer_copy_rect: ['dxwl_buffer_copy_rect', 'i32(i32,i32,i32,i32,i32,ptr,i32)'],
  buffer_fd: ['dxwl_buffer_fd', 'i32(i32,ptr,ptr,ptr,ptr,ptr)'],
  popup_done: ['dxwl_popup_done', 'i32(i32)'],
  decoration: ['dxwl_decoration', 'i32(i32,i32)'],
  surface_scale: ['dxwl_surface_scale', 'i32(i32,i32)'],
  output: ['dxwl_output', 'i32(i32,i32,i32,str,str,str)'],
  output_add: ['dxwl_output_add', 'i32(i32,i32,i32,i32,i32,i32,i32,i32)'],
  output_meta: ['dxwl_output_meta', 'i32(i32,str,str,str,str,i32,i32)'],
  output_logical: ['dxwl_output_logical', 'i32(i32,i32,i32,i32,i32)'],
  output_remove: ['dxwl_output_remove', 'i32(i32)'],
  output_enter: ['dxwl_output_enter', 'i32(i32,i32)'],
  output_leave: ['dxwl_output_leave', 'i32(i32,i32)'],
  presentation_done: ['dxwl_presentation_done', 'i32(i32,i32,i32,i32,i32,i32,i32,i32)'],
  presentation_discarded: ['dxwl_presentation_discarded', 'i32(i32)'],
  presentation_sync_output: ['dxwl_presentation_sync_output', 'i32(i32,i32)'],
  set_keymap: ['dxwl_set_keymap', 'i32(str,i64)'],
  keyboard_repeat_info: ['dxwl_keyboard_repeat_info', 'i32(i32,i32,i32)'],
  keyboard_enter: ['dxwl_keyboard_enter', 'i32(i32,i32)'],
  keyboard_leave: ['dxwl_keyboard_leave', 'i32(i32,i32)'],
  keyboard_key: ['dxwl_keyboard_key', 'i32(i32,i32,i32,i32)'],
  keyboard_modifiers: ['dxwl_keyboard_modifiers', 'i32(i32,i32,i32,i32,i32)'],
  pointer_enter: ['dxwl_pointer_enter', 'i32(i32,i32,i32,i32)'],
  pointer_leave: ['dxwl_pointer_leave', 'i32(i32,i32)'],
  pointer_motion: ['dxwl_pointer_motion', 'i32(i32,i32,i32,i32)'],
  pointer_button: ['dxwl_pointer_button', 'i32(i32,i32,i32,i32)'],
  pointer_axis: ['dxwl_pointer_axis', 'i32(i32,i32,i32,i32)'],
  pointer_frame: ['dxwl_pointer_frame', 'i32(i32)'],
  pointer_axis_source: ['dxwl_pointer_axis_source', 'i32(i32,i32)'],
  pointer_axis_value120: ['dxwl_pointer_axis_value120', 'i32(i32,i32,i32)'],
  pointer_axis_discrete: ['dxwl_pointer_axis_discrete', 'i32(i32,i32,i32)'],
  data_read: ['dxwl_data_read', 'i32(i32,str)'],
  data_source: ['dxwl_data_source', 'i32(i32,str)'],
  data_supply: ['dxwl_data_supply', 'i32(i32,ptr,i32)'],
  data_pump: ['dxwl_data_pump', 'i32()'],
  data_source_destroy: ['dxwl_data_source_destroy', 'i32(i32)'],
  selection_offer: ['dxwl_selection_offer', 'i32(i32,i32)'],
  text_input_preedit: ['dxwl_text_input_preedit', 'i32(i32,str,i32,i32)'],
  text_input_commit_string: ['dxwl_text_input_commit_string', 'i32(i32,str)'],
  text_input_delete_surrounding: ['dxwl_text_input_delete_surrounding', 'i32(i32,i32,i32)'],
  text_input_done: ['dxwl_text_input_done', 'i32(i32)'],
  input_method_activate: ['dxwl_input_method_activate', 'i32(i32)'],
  input_method_deactivate: ['dxwl_input_method_deactivate', 'i32(i32)'],
  input_method_surrounding_text: ['dxwl_input_method_surrounding_text', 'i32(i32,str,i32,i32)'],
  input_method_text_change_cause: ['dxwl_input_method_text_change_cause', 'i32(i32,i32)'],
  input_method_content_type: ['dxwl_input_method_content_type', 'i32(i32,i32,i32)'],
  input_method_done: ['dxwl_input_method_done', 'i32(i32)'],
  input_popup_rect: ['dxwl_input_popup_rect', 'i32(i32,i32,i32,i32,i32)'],
  idle_notification_idled: ['dxwl_idle_notification_idled', 'i32(i32)'],
  idle_notification_resumed: ['dxwl_idle_notification_resumed', 'i32(i32)'],
  pointer_constraint_activate: ['dxwl_pointer_constraint_activate', 'i32(i32,i32)'],
  relative_motion: ['dxwl_relative_motion', 'i32(i32,i32,i32,i32,i32,i32)'],
  gesture_swipe_begin: ['dxwl_gesture_swipe_begin', 'i32(i32,i32,i32)'],
  gesture_swipe_update: ['dxwl_gesture_swipe_update', 'i32(i32,i32,i32,i32)'],
  gesture_swipe_end: ['dxwl_gesture_swipe_end', 'i32(i32,i32,i32)'],
  gesture_pinch_begin: ['dxwl_gesture_pinch_begin', 'i32(i32,i32,i32)'],
  gesture_pinch_update: ['dxwl_gesture_pinch_update', 'i32(i32,i32,i32,i32,i32,i32)'],
  gesture_pinch_end: ['dxwl_gesture_pinch_end', 'i32(i32,i32,i32)'],
  gesture_hold_begin: ['dxwl_gesture_hold_begin', 'i32(i32,i32,i32)'],
  gesture_hold_end: ['dxwl_gesture_hold_end', 'i32(i32,i32,i32)'],
  touch_down: ['dxwl_touch_down', 'i32(i32,i32,i32,i32,i32,i32)'],
  touch_motion: ['dxwl_touch_motion', 'i32(i32,i32,i32,i32,i32)'],
  touch_up: ['dxwl_touch_up', 'i32(i32,i32,i32)'],
  touch_frame: ['dxwl_touch_frame', 'i32(i32)'],
  touch_cancel: ['dxwl_touch_cancel', 'i32(i32)'],
  seat_capabilities: ['dxwl_seat_capabilities', 'i32(i32,i32)'],
  buffer_plane_count: ['dxwl_buffer_plane_count', 'i32(i32)'],
  buffer_plane_info: ['dxwl_buffer_plane_info', 'i32(i32,i32,ptr,i32)'],
  dmabuf_config: ['dxwl_dmabuf_config', 'i32(str,i32,i32)'],
  dmabuf_device: ['dxwl_dmabuf_device', 'i32(i32,i32)'],
  dmabuf_reset: ['dxwl_dmabuf_reset', 'i32()'],
  dmabuf_format: ['dxwl_dmabuf_format', 'i32(i32,i32,i32)'],
  syncobj_device: ['dxwl_syncobj_device', 'i32(i32)'],
  primary_read: ['dxwl_primary_read', 'i32(i32,str)'],
  primary_source: ['dxwl_primary_source', 'i32(i32,str)'],
  primary_supply: ['dxwl_primary_supply', 'i32(i32,ptr,i32)'],
  primary_supply_begin: ['dxwl_primary_supply_begin', 'i32(i32)'],
  primary_supply_chunk: ['dxwl_primary_supply_chunk', 'i32(i32,ptr,i32)'],
  primary_supply_end: ['dxwl_primary_supply_end', 'i32(i32)'],
  primary_pump: ['dxwl_primary_pump', 'i32()'],
  primary_source_destroy: ['dxwl_primary_source_destroy', 'i32(i32)'],
  data_supply_begin: ['dxwl_data_supply_begin', 'i32(i32)'],
  data_supply_chunk: ['dxwl_data_supply_chunk', 'i32(i32,ptr,i32)'],
  data_supply_end: ['dxwl_data_supply_end', 'i32(i32)'],
  drag_read: ['dxwl_drag_read', 'i32(i32,str)'],
  dnd_icon: ['dxwl_dnd_icon', 'i32(i32,i32)'],
  dnd_source_action: ['dxwl_dnd_source_action', 'i32(i32,i32)'],
  dnd_drop_performed: ['dxwl_dnd_drop_performed', 'i32(i32)'],
  dnd_source_drop_performed: ['dxwl_dnd_drop_performed', 'i32(i32)'],
  dnd_finished: ['dxwl_dnd_finished', 'i32(i32,i32)'],
  dnd_cancelled: ['dxwl_dnd_cancelled', 'i32(i32)'],
  dnd_target_begin: ['dxwl_dnd_target_begin', 'i32(i32,i32,str)'],
  dnd_target_enter: ['dxwl_dnd_target_enter', 'i32(i32,i32,i32,i32)'],
  dnd_target_motion: ['dxwl_dnd_target_motion', 'i32(i32,i32,i32)'],
  dnd_target_leave: ['dxwl_dnd_target_leave', 'i32(i32)'],
  dnd_target_drop: ['dxwl_dnd_target_drop', 'i32(i32)'],
  capture_session_configure: ['dxwl_capture_session_configure', 'i32(i32,i32,i32,i32)'],
  capture_write: ['dxwl_capture_write', 'i32(i32,i32,ptr,i32,i32,i32)'],
  capture_damage: ['dxwl_capture_damage', 'i32(i32,i32,i32,i32,i32)'],
  capture_ready: ['dxwl_capture_ready', 'i32(i32,i32)'],
  capture_failed: ['dxwl_capture_failed', 'i32(i32,i32)'],
  screencopy_buffer: ['dxwl_screencopy_buffer', 'i32(i32,i32,i32,i32,i32)'],
  screencopy_write: ['dxwl_screencopy_write', 'i32(i32,i32,ptr,i32,i32,i32)'],
  screencopy_damage: ['dxwl_screencopy_damage', 'i32(i32,i32,i32,i32,i32)'],
  screencopy_ready: ['dxwl_screencopy_ready', 'i32(i32)'],
  screencopy_failed: ['dxwl_screencopy_failed', 'i32(i32)'],
  layer_configure: ['dxwl_layer_configure', 'i32(i32,i32,i32)'],
})

const the_error = (error) => error
const the_null = () => null
const noop = () => {}
const decoder = new TextDecoder()

const executable = async () => {
  const result = await new Command('sh', {
    args: ['-c', 'readlink -f /proc/$PPID/exe'],
    stdout: { encoding: 'utf8' },
  }).output().catch(the_error)
  if (result instanceof Error || !result.success) return null
  const path = String(result.stdout ?? '').trim()
  return path === '' ? null : path
}

const installed_library = async () => {
  const exe = await executable()
  if (exe === null) return null
  const root = exe.replace(/\/bin\/[^/]+$/, '')
  return root === exe ? null : `${root}/lib/${LIBRARY}`
}

const resolved_library = async () => {
  const layout = await import('../../tools/cli/layout.js').catch(the_error)
  if (layout instanceof Error) return null
  const dir = await layout.lib_dir().catch(the_error)
  return typeof dir === 'string' && dir !== '' ? `${dir}/${LIBRARY}` : null
}

const candidates_of = async (library) => {
  if (library !== LIBRARY) return [library]
  const installed = await installed_library()
  const resolved = await resolved_library()
  return [env('DOMINUX_WL'), installed, resolved, ...DEV_CANDIDATES].filter(Boolean)
}

const open_library = async (library) => {
  for (const candidate of await candidates_of(library)) {
    const opened = await dlopen(candidate).catch(the_null)
    if (opened !== null) return opened
  }
  return null
}

const resolve_symbols = async (lib) => {
  const entries = await Promise.all(
    Object.entries(SYMBOLS).map(async ([key, [name, signature]]) => {
      const symbol = await lib.symbol(name, signature).catch(the_null)
      if (symbol === null && !OPTIONAL.has(key)) return [key, null]
      return [key, { symbol, name }]
    }),
  )
  if (entries.some(([, entry]) => entry === null)) return null
  const symbols = Object.fromEntries(entries)
  if (symbols.abi.symbol !== null) {
    const version = await Promise.resolve().then(() => symbols.abi.symbol.call()).catch(the_null)
    if (!Number.isInteger(version) || version !== ABI_VERSION) return null
  }
  return symbols
}

const read_socket = async (symbol) => {
  if (symbol === null) return ''
  const path = await Promise.resolve(symbol.call()).catch(the_null)
  if (!isPointer(path) || pointerHandle(path) === 0) return ''
  const bytes = await readMemory(path, SOCKET_BYTES).catch(the_null)
  if (bytes === null) return ''
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

const attach_sink = async (lib, on_event, ack_symbol) => {
  const queue = []
  const sink = await lib.callback(SINK_SIGNATURE, (_user, event) => {
    queue.push(readMemory(event, EVENT_BYTES).then(parse_event, the_null))
  }).catch(the_null)
  if (sink === null) return null
  const flush = async () => {
    const batch = queue.splice(0)
    for (const pending of batch) {
      const event = await pending.catch(the_null)
      if (event === null || !is_known_event(event.type)) continue
      await Promise.resolve().then(() => on_event(event)).catch(noop)
    }
    if (batch.length > 0 && ack_symbol !== null) {
      await Promise.resolve(ack_symbol.call(batch.length)).catch(noop)
    }
  }
  return { sink, flush }
}

export const LIBRARY_NAME = LIBRARY

export const open_wlhost = async (library = LIBRARY) => {
  const lib = await open_library(library)
  if (lib === null) return null
  const symbols = await resolve_symbols(lib)
  if (symbols === null) {
    await lib.close().catch(noop)
    return null
  }
  let closed = false
  const symbol_of = (name) => symbols[name]?.symbol ?? null
  const call = (name, ...args) => {
    const symbol = symbol_of(name)
    return symbol === null ? Promise.resolve(0) : Promise.resolve(symbol.call(...args))
  }
  const close = () => {
    if (closed) return Promise.resolve(null)
    closed = true
    return lib.close().catch(noop)
  }
  const abi = symbols.abi.symbol === null ? 1 : ABI_VERSION
  return {
    abi,
    call,
    has: (name) => symbol_of(name) !== null,
    subscribe: (sink) => call('subscribe', sink, NULL),
    socket_path: () => read_socket(symbol_of('socket')),
    attach_sink: (on_event) => attach_sink(lib, on_event, symbol_of('event_ack')),
    close,
  }
}
