export {
  CAP_CLIPBOARD,
  CAP_DEFLATE_RAW,
  CAP_DIRTY,
  CAPABILITIES,
  ENCODING_DEFLATE_RAW,
  ENCODING_RAW,
  ENCODINGS,
  FRAME_FORMATS,
  INPUT_KINDS,
  MESSAGE_TYPES,
  PROTOCOL_VERSION,
  SELECTIONS,
  SUBSCRIPTION_MODES,
  TEXT_MIMES,
  TYPE_NAMES,
  WINDOW_ACTIONS,
} from './protocol-constants.js'
export {
  frame_payload_bytes,
  normalize_frame_meta,
  normalize_window_meta,
  parse_message,
  validate_frame_meta,
  validate_input,
  validate_window_meta,
} from './protocol-validate.js'
import { ENCODING_RAW, MESSAGE_TYPES, PROTOCOL_VERSION, TEXT_MIMES, TYPE_NAMES } from './protocol-constants.js'
const EMPTY_PAYLOAD = new Uint8Array(0)
const message = (type, metadata, payload = EMPTY_PAYLOAD, encoding = ENCODING_RAW) => ({
  type,
  metadata,
  payload,
  encoding,
})
const hello_fields = ({ proto = PROTOCOL_VERSION, id, display, caps = [] } = {}) => ({
  proto,
  id,
  display,
  caps: [...caps],
})
export const hello = ({ nonce, ...fields } = {}) => message(MESSAGE_TYPES.HELLO, { ...hello_fields(fields), nonce })
export const challenge = ({ nonce, proof } = {}) => message(MESSAGE_TYPES.CHALLENGE, { nonce, proof })
export const auth = ({ nonce, proof } = {}) => message(MESSAGE_TYPES.AUTH, { nonce, proof })
export const welcome = (fields = {}) => message(MESSAGE_TYPES.WELCOME, hello_fields(fields))
export const error_message = ({ code = 'error', message: text } = {}) =>
  message(MESSAGE_TYPES.ERROR, { code, message: text })
export const window_list = ({ windows = [] } = {}) => message(MESSAGE_TYPES.WINDOW_LIST, { windows })
export const window_message = ({ action = 'update', window } = {}) => message(MESSAGE_TYPES.WINDOW, { action, window })
export const subscribe = ({ window, mode = 'mirror', clipboard = false } = {}) =>
  message(MESSAGE_TYPES.SUBSCRIBE, { window, mode, clipboard })
export const unsubscribe = ({ window } = {}) => message(MESSAGE_TYPES.UNSUBSCRIBE, { window })
const frame_rects = ({ width, height, full, rects }) => rects ?? (full ? [{ x: 0, y: 0, w: width, h: height }] : [])
export const frame = (
  {
    window,
    serial,
    width,
    height,
    format = 'bgra8888',
    full = false,
    rects,
    payload = EMPTY_PAYLOAD,
    encoding = ENCODING_RAW,
  } = {},
) =>
  message(
    MESSAGE_TYPES.FRAME,
    { window, serial, width, height, format, full, rects: frame_rects({ width, height, full, rects }) },
    payload,
    encoding,
  )
export const window_ack = ({ window, serial } = {}) => message(MESSAGE_TYPES.WINDOW_ACK, { window, serial })
export const paint_ack = ({ window, serial } = {}) => message(MESSAGE_TYPES.PAINT_ACK, { window, serial })
export const input = (metadata = {}) => message(MESSAGE_TYPES.INPUT, metadata)
export const clipboard_offer = ({ selection = 'CLIPBOARD', mimes = TEXT_MIMES } = {}) =>
  message(MESSAGE_TYPES.CLIPBOARD_OFFER, { selection, mimes: [...mimes] })
export const clipboard_request = ({ selection = 'CLIPBOARD', mime = 'UTF8_STRING' } = {}) =>
  message(MESSAGE_TYPES.CLIPBOARD_REQUEST, { selection, mime })
export const clipboard_data = ({ selection = 'CLIPBOARD', mime = 'UTF8_STRING', data = '' } = {}) =>
  message(MESSAGE_TYPES.CLIPBOARD_DATA, { selection, mime, data })
export const ping = ({ id = 0 } = {}) => message(MESSAGE_TYPES.PING, { id })
export const pong = ({ id = 0 } = {}) => message(MESSAGE_TYPES.PONG, { id })
export const message_type_name = (type) => TYPE_NAMES[type] ?? null
