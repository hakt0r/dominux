// host — the wayland-side handle over wlhost: start/stop, event batch queue,
// socket and poll fd, commands and dispatch. No direct FFI imports.

import { LIBRARY_NAME, open_wlhost } from '../backend/wlhost.js'

const COMMANDS = Object.freeze([
  'configure', 'frame_done', 'release_buffer', 'close_surface', 'buffer_copy',
  'buffer_fd', 'popup_done', 'decoration', 'surface_scale', 'output', 'presentation_done',
])
const OPTIONAL_COMMANDS = Object.freeze([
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
])

const noop = () => {}
const the_error = (error) => error
const default_report = (error) => console.error('dominux: wayland dispatch failed:', error?.stack ?? error)

const available = (host, name) => typeof host.has !== 'function' || host.has(name)
const commands_of = (host) => {
  const names = [...COMMANDS, ...OPTIONAL_COMMANDS.filter((name) => available(host, name))]
  return Object.fromEntries(names.map((name) => [name, (...args) => host.call(name, ...args)]))
}

export const open_commands = async (library = LIBRARY_NAME) => {
  const host = await open_wlhost(library)
  return host === null ? null : commands_of(host)
}

export const create_host = async (wl, name, on_event = noop, { report = default_report } = {}) => {
  const abort = async () => {
    await wl.call('stop').catch(noop)
    await wl.close()
  }
  const started = await wl.call('start', String(name)).catch(the_error)
  if (started !== 0) {
    await wl.close()
    return null
  }
  const attached = await wl.attach_sink(on_event)
  if (attached === null || Number(await wl.subscribe(attached.sink).catch(the_error)) !== 0) {
    await abort()
    return null
  }
  const fd = Number(await wl.call('fd').catch(the_error))
  if (!Number.isInteger(fd) || fd < 0) {
    await abort()
    return null
  }
  let stopped = false
  let reported = false
  let droppedSeen = 0
  let droppedReported = false
  const report_failure = (error) => {
    if (reported) return null
    reported = true
    report(error)
    return null
  }
  const check_dropped = async () => {
    if (!wl.has('events_dropped')) return
    const total = Number(await wl.call('events_dropped').catch(the_error))
    if (!Number.isFinite(total) || total <= droppedSeen) return
    droppedSeen = total
    if (droppedReported) return
    droppedReported = true
    report(new Error(`dominux: wayland event queue dropped ${total} event(s)`))
  }
  const dispatch = async () => {
    const result = await wl.call('dispatch', 0).catch(the_error)
    if (result instanceof Error) return report_failure(result)
    if (typeof result === 'number' && result < 0) {
      return report_failure(new Error(`dominux: dxwl_dispatch failed (${result})`))
    }
    reported = false
    await attached.flush()
    await check_dropped()
    return null
  }
  const stop = async () => {
    if (stopped) return
    stopped = true
    await wl.call('stop').catch(noop)
    await wl.close()
  }
  const call = (name, ...args) => wl.call(name, ...args)
  const set_keymap = (text) => call('set_keymap', text, text.length + 1).catch(noop)
  const flush_clients = () => call('flush_clients').catch(noop)
  const socket = await wl.socket_path()
  return {
    fd,
    socket,
    abi: Number.isInteger(wl.abi) ? wl.abi : 1,
    commands: commands_of(wl),
    has: (name) => wl.has(name),
    call,
    dispatch,
    stop,
    flush_clients,
    set_keymap,
  }
}

export const open_host = async (name, on_event = noop, options = {}) => {
  const wl = await open_wlhost(options.library ?? LIBRARY_NAME)
  if (wl === null) return null
  return create_host(wl, name, on_event, options)
}
