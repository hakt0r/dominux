// display — open the Wayland host, own its event queue and expose the poll fd.
// Every failure degrades to `null`: a host without libwayland must still run X11.

import { dlopen, isPointer, pointer, pointerHandle, readMemory } from 'rt:ffi'
import { env } from 'rt:io'
import { decode_event, is_known_event } from './events.js'

const LIBRARY = 'libdominux-wl.so.1'
const SOCKET_BYTES = 4096
const SINK_SIGNATURE = 'void(ptr,ptr)'
const NULL = pointer(0)

const SYMBOLS = Object.freeze([
  ['start', 'dxwl_start', 'i32(str)'],
  ['subscribe', 'dxwl_subscribe', 'i32(ptr,ptr)'],
  ['socket', 'dxwl_socket', 'ptr()'],
  ['fd', 'dxwl_fd', 'i32()'],
  ['dispatch', 'dxwl_dispatch', 'i32(i32)'],
  ['flush_clients', 'dxwl_flush', 'i32()'],
  ['stop', 'dxwl_stop', 'void()'],
  ['keyboard_enter', 'dxwl_keyboard_enter', 'i32(i32,i32)'],
  ['keyboard_leave', 'dxwl_keyboard_leave', 'i32(i32,i32)'],
  ['keyboard_key', 'dxwl_keyboard_key', 'i32(i32,i32,i32,i32)'],
  ['keyboard_modifiers', 'dxwl_keyboard_modifiers', 'i32(i32,i32,i32,i32,i32)'],
  ['pointer_enter', 'dxwl_pointer_enter', 'i32(i32,i32,i32,i32)'],
  ['pointer_leave', 'dxwl_pointer_leave', 'i32(i32,i32)'],
  ['pointer_motion', 'dxwl_pointer_motion', 'i32(i32,i32,i32,i32)'],
  ['pointer_button', 'dxwl_pointer_button', 'i32(i32,i32,i32,i32)'],
  ['pointer_axis', 'dxwl_pointer_axis', 'i32(i32,i32,i32,i32)'],
  ['set_keymap', 'dxwl_set_keymap', 'i32(str,i64)'],
  ['data_read', 'dxwl_data_read', 'i32(i32,str)'],
  ['data_source', 'dxwl_data_source', 'i32(i32,str)'],
  ['data_supply', 'dxwl_data_supply', 'i32(i32,ptr,i32)'],
  ['data_source_destroy', 'dxwl_data_source_destroy', 'i32(i32)'],
  ['selection_offer', 'dxwl_selection_offer', 'i32(i32,i32)'],
])

const the_error = (error) => error
const the_null = () => null
const noop = () => {}

const candidates_of = (library) =>
  library === LIBRARY
    ? [env('DOMINUX_WL'), LIBRARY, 'native/libdominux-wl.so.1', 'projects/dominux/native/libdominux-wl.so.1'].filter(Boolean)
    : [library]

const open_library = async (library) => {
  let failure = null
  const remember = (error) => (failure = error, null)
  for (const candidate of candidates_of(library)) {
    const opened = await dlopen(candidate).catch(remember)
    if (opened !== null) return opened
  }
  throw failure ?? new Error(`cannot open ${library}`)
}

const resolve_symbols = async (lib) => {
  const entries = await Promise.all(
    SYMBOLS.map(async ([key, name, signature]) => [key, await lib.symbol(name, signature)]),
  )
  return Object.fromEntries(entries)
}

const read_socket = async (symbol) => {
  const path = await symbol.call().catch(the_null)
  if (!isPointer(path) || pointerHandle(path) === 0) return ''
  const bytes = await readMemory(path, SOCKET_BYTES).catch(the_null)
  if (bytes === null) return ''
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

export const open_display = async (name, on_event = noop, { library = LIBRARY } = {}) => {
  const lib = await open_library(library).catch(the_null)
  if (lib === null) return null
  const close = () => lib.close().catch(noop)
  const symbols = await resolve_symbols(lib).catch(the_error)
  if (symbols instanceof Error) {
    await close()
    return null
  }
  if (await symbols.start.call(String(name)).catch(the_error) !== 0) {
    await close()
    return null
  }
  const abort = async () => {
    await symbols.stop.call().catch(noop)
    await close()
  }
  const queue = []
  const sink = await lib
    .callback(SINK_SIGNATURE, (_user, event) => queue.push(decode_event(event)))
    .catch(the_null)
  if (sink === null || await symbols.subscribe.call(sink, NULL).catch(the_error) !== 0) {
    await abort()
    return null
  }
  const fd = Number(await symbols.fd.call().catch(the_error))
  if (!Number.isInteger(fd) || fd < 0) {
    await abort()
    return null
  }
  let stopped = false
  const flush = async () => {
    const batch = queue.splice(0)
    for (const reading of batch) {
      const event = await reading.catch(the_null)
      if (event === null || !is_known_event(event.type)) continue
      await Promise.resolve().then(() => on_event(event)).catch(noop)
    }
  }
  const dispatch = async () => {
    await symbols.dispatch.call(0).catch(noop)
    await flush()
  }
  const stop = async () => {
    if (stopped) return
    stopped = true
    await symbols.stop.call().catch(noop)
    await close()
  }
  const socket = await read_socket(symbols.socket)
  const call = (name, ...args) => {
    const symbol = symbols[name]
    if (symbol === undefined) return 0
    return symbol.call(...args)
  }
  const set_keymap = (text) => Promise.resolve(call('set_keymap', text, text.length + 1)).catch(noop)
  const flush_clients = () => Promise.resolve(call('flush_clients')).catch(noop)
  return { fd, socket, dispatch, stop, call, flush_clients, set_keymap }
}
