import { open_native } from './native.js'
import { the_error } from '../async.js'
export const POPUP_LIBRARY = 'libdominux-popup.so.1', POPUP_ENV = 'DOMINUX_POPUP'
export const POPUP_ALIASES = Object.freeze(['libdominux-popup.so']), POPUP_NO_LIB = -1
const POPUP_SYMBOL_TABLE = {
  popup_open: ['dx_popup_open', 'i32(str, i32, i32, i32, i32)'],
  popup_update: ['dx_popup_update', 'i32(str)'],
  popup_move: ['dx_popup_move', 'i32(i32, i32, i32, i32)'],
  popup_eval: ['dx_popup_eval', 'i32(str)'],
  popup_prefetch: ['dx_popup_prefetch', 'i32(str, i32, i32)'],
  popup_grab: ['dx_popup_grab', 'i32(i32)'],
  popup_show: ['dx_popup_show', 'i32()'],
  popup_close: ['dx_popup_close', 'i32()'],
  popup_poll: ['dx_popup_poll', 'i32(ptr, i32)'],
  popup_frame: ['dx_popup_frame', 'i32(ptr, i32, ptr)'],
  popup_alive: ['dx_popup_alive', 'i32()'],
  popup_event_fd: ['dx_popup_event_fd', 'i32()'],
}
Object.defineProperty(POPUP_SYMBOL_TABLE, 'popup_fd', {
  value: Object.freeze(['dx_popup_fd', 'i32()']),
  enumerable: false,
})
export const POPUP_SYMBOLS = Object.freeze(POPUP_SYMBOL_TABLE)

const has_options = (options) => options !== null && typeof options === 'object' && Object.keys(options).length > 0
const wrap = (call) => ({
  popup_open: (document, x, y, width, height) => call.popup_open(document, x, y, width, height),
  popup_update: (document) => call.popup_update(document),
  popup_move: (x, y, width, height) => call.popup_move(x, y, width, height),
  popup_eval: (script) => call.popup_eval(script),
  popup_prefetch: (document, width, height) => call.popup_prefetch(document, width, height),
  popup_grab: (enable) => call.popup_grab(enable ? 1 : 0),
  popup_show: () => call.popup_show(),
  popup_close: () => call.popup_close(),
  popup_poll: (buffer, capacity) => call.popup_poll(buffer, capacity),
  popup_frame: (buffer, capacity, meta) => call.popup_frame(buffer, capacity, meta),
  popup_alive: () => call.popup_alive(),
  popup_event_fd: () => call.popup_event_fd(),
  popup_fd: () => call.popup_event_fd(),
})
const open_popup = async (options) => {
  const opened = await open_native(POPUP_LIBRARY, {
    env: POPUP_ENV,
    aliases: POPUP_ALIASES,
    symbols: POPUP_SYMBOLS,
    ...options,
  })
  if (opened instanceof Error) return opened
  return { lib: opened.lib, path: opened.path, ...wrap(opened.symbols) }
}
let loading = null
export const load_popup = (options = {}) => {
  if (has_options(options)) return open_popup(options)
  if (loading === null) {
    loading = open_popup({}).catch((error) => {
      loading = null
      return error
    })
  }
  return loading
}
export const reset_popup = () => {
  loading = null
}
export const call_popup = async (key, args = [], options = {}) => {
  const adapter = await load_popup(options).catch(the_error)
  if (adapter instanceof Error) return POPUP_NO_LIB
  return adapter[key](...args)
}
