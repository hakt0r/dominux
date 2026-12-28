export { ENCODING_DEFLATE_RAW, ENCODING_RAW, ENCODINGS } from './wire.js'
export const PROTOCOL_VERSION = 1
export const CAP_DIRTY = 'dirty'
export const CAP_DEFLATE_RAW = 'deflate-raw'
export const CAP_CLIPBOARD = 'clipboard'
export const CAPABILITIES = Object.freeze([CAP_DIRTY, CAP_DEFLATE_RAW, CAP_CLIPBOARD])
export const MESSAGE_TYPES = Object.freeze({
  HELLO: 1,
  CHALLENGE: 2,
  AUTH: 3,
  WELCOME: 4,
  ERROR: 5,
  WINDOW_LIST: 6,
  WINDOW: 7,
  SUBSCRIBE: 8,
  UNSUBSCRIBE: 9,
  FRAME: 10,
  WINDOW_ACK: 11,
  PAINT_ACK: 12,
  INPUT: 13,
  CLIPBOARD_OFFER: 14,
  CLIPBOARD_REQUEST: 15,
  CLIPBOARD_DATA: 16,
  PING: 17,
  PONG: 18,
})
export const TYPE_NAMES = Object.freeze(
  Object.fromEntries(Object.entries(MESSAGE_TYPES).map(([name, value]) => [value, name])),
)
export const WINDOW_ACTIONS = Object.freeze(['add', 'update', 'remove'])
export const SUBSCRIPTION_MODES = Object.freeze(['mirror'])
export const FRAME_FORMATS = Object.freeze(['bgra8888', 'bgrx8888'])
export const INPUT_KINDS = Object.freeze(['motion', 'button', 'key', 'scroll', 'focus'])
export const SELECTIONS = Object.freeze(['CLIPBOARD', 'PRIMARY'])
export const TEXT_MIMES = Object.freeze(['UTF8_STRING', 'text/plain;charset=utf-8', 'STRING', 'TEXT'])
