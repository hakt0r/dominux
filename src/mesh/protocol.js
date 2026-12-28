import { ENCODING_RAW, ENCODING_DEFLATE_RAW, ENCODINGS } from './wire.js'

export { ENCODING_RAW, ENCODING_DEFLATE_RAW, ENCODINGS }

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
export const TYPE_NAMES = Object.freeze(Object.fromEntries(Object.entries(MESSAGE_TYPES).map(([name, value]) => [value, name])))

export const WINDOW_ACTIONS = Object.freeze(['add', 'update', 'remove'])
export const SUBSCRIPTION_MODES = Object.freeze(['mirror'])
export const FRAME_FORMATS = Object.freeze(['bgra8888', 'bgrx8888'])
export const INPUT_KINDS = Object.freeze(['motion', 'button', 'key', 'scroll', 'focus'])
export const SELECTIONS = Object.freeze(['CLIPBOARD', 'PRIMARY'])
export const TEXT_MIMES = Object.freeze(['UTF8_STRING', 'text/plain;charset=utf-8', 'STRING', 'TEXT'])

const EMPTY_PAYLOAD = new Uint8Array(0)
const WINDOW_ID = /^[^/\s]+\/[^/\s]+\/0x[0-9a-fA-F]+$/
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const is_text = (value) => typeof value === 'string' && value.trim() !== ''
const is_int = (value) => Number.isInteger(value)
const is_uint = (value) => Number.isInteger(value) && value >= 0
const is_window_id = (value) => typeof value === 'string' && WINDOW_ID.test(value)
const is_class = (value) => Array.isArray(value) && value.length === 2 && value.every((item) => typeof item === 'string')
const unique = (items) => [...new Set(items)]
const check = (errors, condition, message) => {
  if (!condition) errors.push(message)
}

const bytes_of = (value) => {
  if (value === undefined || value === null) return new Uint8Array(0)
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  return null
}

const text_list = (value, label, required) => {
  if (!Array.isArray(value)) return { errors: [`${label} must be an array`], value: [] }
  const errors = []
  const items = []
  value.forEach((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') errors.push(`${label}[${index}] must be a non-empty string`)
    else items.push(item.trim())
  })
  const out = unique(items)
  if (required && out.length === 0) errors.push(`${label} must not be empty`)
  return { errors, value: out }
}

const caps_of = (value) => text_list(value, 'caps', false)
const strings_of = (value, label, options = {}) => text_list(value, label, options.required === true)

const window_ref = (value, label, errors, optional) => {
  if ((value === undefined || value === null) && optional) return
  check(errors, is_window_id(value), `${label} must be a host/display/0xid window id`)
}

export const normalize_window_meta = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  const geo = is_object(source.geometry) ? source.geometry : {}
  const hints = is_object(source.size_hints) ? source.size_hints : {}
  const window_class = Array.isArray(source.class) ? [...source.class] : ['', '']
  return {
    window: source.window ?? '',
    title: source.title ?? '',
    class: window_class,
    geometry: {
      x: geo.x ?? 0, y: geo.y ?? 0, width: geo.width ?? 0, height: geo.height ?? 0, border: geo.border ?? 0,
    },
    override_redirect: source.override_redirect === true,
    transient_for: source.transient_for ?? null,
    wm_type: source.wm_type ?? 'normal',
    size_hints: { min_w: hints.min_w ?? 0, min_h: hints.min_h ?? 0, max_w: hints.max_w ?? 0, max_h: hints.max_h ?? 0 },
    parent: source.parent ?? null,
  }
}

export const validate_window_meta = (raw) => {
  if (!is_object(raw)) return { ok: false, errors: ['window metadata must be an object'] }
  const errors = []
  check(errors, is_window_id(raw.window), 'window must be a host/display/0xid window id')
  check(errors, raw.title === undefined || typeof raw.title === 'string', 'title must be a string')
  check(errors, raw.class === undefined || is_class(raw.class), 'class must be two strings')
  check(errors, is_object(raw.geometry), 'geometry must be an object')
  const geo = is_object(raw.geometry) ? raw.geometry : {}
  check(errors, is_int(geo.x), 'geometry.x must be an integer')
  check(errors, is_int(geo.y), 'geometry.y must be an integer')
  check(errors, is_int(geo.width) && geo.width > 0, 'geometry.width must be a positive integer')
  check(errors, is_int(geo.height) && geo.height > 0, 'geometry.height must be a positive integer')
  check(errors, is_uint(geo.border), 'geometry.border must be a non-negative integer')
  check(errors, raw.override_redirect === undefined || typeof raw.override_redirect === 'boolean', 'override_redirect must be a boolean')
  window_ref(raw.transient_for, 'transient_for', errors, true)
  check(errors, raw.wm_type === undefined || is_text(raw.wm_type), 'wm_type must be a non-empty string')
  if (raw.size_hints !== undefined) {
    check(errors, is_object(raw.size_hints), 'size_hints must be an object')
    const hints = is_object(raw.size_hints) ? raw.size_hints : {}
    for (const key of ['min_w', 'min_h', 'max_w', 'max_h']) {
      check(errors, hints[key] === undefined || is_uint(hints[key]), `size_hints.${key} must be a non-negative integer`)
    }
    const min_w = hints.min_w ?? 0
    const min_h = hints.min_h ?? 0
    const max_w = hints.max_w ?? 0
    const max_h = hints.max_h ?? 0
    check(errors, !(max_w > 0 && max_w < min_w), 'size_hints.max_w must not be smaller than min_w')
    check(errors, !(max_h > 0 && max_h < min_h), 'size_hints.max_h must not be smaller than min_h')
  }
  window_ref(raw.parent, 'parent', errors, true)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, window: normalize_window_meta(raw) }
}

const normalize_rect = (raw) => (is_object(raw) ? { x: raw.x, y: raw.y, w: raw.w, h: raw.h } : {})
const rect_errors = (errors, raw, width, height, label) => {
  if (!is_object(raw)) {
    check(errors, false, `${label} must be an object`)
    return
  }
  check(errors, is_uint(raw.x), `${label}.x must be a non-negative integer`)
  check(errors, is_uint(raw.y), `${label}.y must be a non-negative integer`)
  check(errors, is_int(raw.w) && raw.w > 0, `${label}.w must be a positive integer`)
  check(errors, is_int(raw.h) && raw.h > 0, `${label}.h must be a positive integer`)
  const inside_width = is_uint(raw.x) && is_int(raw.w) && raw.w > 0 && is_int(width) && raw.x + raw.w <= width
  const inside_height = is_uint(raw.y) && is_int(raw.h) && raw.h > 0 && is_int(height) && raw.y + raw.h <= height
  check(errors, inside_width, `${label} exceeds frame width`)
  check(errors, inside_height, `${label} exceeds frame height`)
}

export const frame_payload_bytes = (rects) =>
  (Array.isArray(rects) ? rects : []).reduce((total, rect) =>
    total + (is_uint(rect?.w) && is_uint(rect?.h) ? rect.w * rect.h * 4 : 0), 0)

export const normalize_frame_meta = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  return {
    window: source.window ?? '',
    serial: source.serial,
    width: source.width,
    height: source.height,
    format: source.format ?? 'bgra8888',
    full: source.full === true,
    rects: Array.isArray(source.rects) ? source.rects.map(normalize_rect) : [],
  }
}

export const validate_frame_meta = (raw) => {
  if (!is_object(raw)) return { ok: false, errors: ['frame metadata must be an object'] }
  const errors = []
  check(errors, is_window_id(raw.window), 'window must be a host/display/0xid window id')
  check(errors, is_uint(raw.serial), 'serial must be a non-negative integer')
  check(errors, is_int(raw.width) && raw.width > 0, 'width must be a positive integer')
  check(errors, is_int(raw.height) && raw.height > 0, 'height must be a positive integer')
  check(errors, raw.format === undefined || FRAME_FORMATS.includes(raw.format), `format must be one of ${FRAME_FORMATS.join(', ')}`)
  check(errors, raw.full === undefined || typeof raw.full === 'boolean', 'full must be a boolean')
  check(errors, Array.isArray(raw.rects), 'rects must be an array')
  if (Array.isArray(raw.rects)) raw.rects.forEach((rect, index) => rect_errors(errors, rect, raw.width, raw.height, `rects[${index}]`))
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: normalize_frame_meta(raw) }
}

const optional_int = (errors, value, label) => check(errors, value === undefined || is_int(value), `${label} must be an integer`)

export const validate_input = (raw) => {
  if (!is_object(raw)) return { ok: false, errors: ['input metadata must be an object'] }
  const errors = []
  check(errors, INPUT_KINDS.includes(raw.kind), `input kind must be one of ${INPUT_KINDS.join(', ')}`)
  check(errors, is_window_id(raw.window), 'input window must be a host/display/0xid window id')
  check(errors, raw.modifiers === undefined || is_uint(raw.modifiers), 'modifiers must be a non-negative integer')
  const metadata = { kind: raw.kind, window: raw.window, modifiers: raw.modifiers ?? 0 }
  if (raw.kind === 'motion') {
    check(errors, is_int(raw.x), 'motion x must be an integer')
    check(errors, is_int(raw.y), 'motion y must be an integer')
    Object.assign(metadata, { x: raw.x, y: raw.y })
  }
  if (raw.kind === 'button') {
    check(errors, is_int(raw.button) && raw.button >= 1, 'button must be a positive integer')
    check(errors, typeof raw.pressed === 'boolean', 'button pressed must be a boolean')
    Object.assign(metadata, { button: raw.button, pressed: raw.pressed })
    optional_int(errors, raw.x, 'button x')
    optional_int(errors, raw.y, 'button y')
    if (raw.x !== undefined) metadata.x = raw.x
    if (raw.y !== undefined) metadata.y = raw.y
  }
  if (raw.kind === 'key') {
    check(errors, is_int(raw.keysym) && raw.keysym > 0, 'key keysym must be a positive integer')
    check(errors, raw.keycode === undefined || is_uint(raw.keycode), 'key keycode must be a non-negative integer')
    check(errors, typeof raw.pressed === 'boolean', 'key pressed must be a boolean')
    Object.assign(metadata, { keysym: raw.keysym, pressed: raw.pressed })
    if (raw.keycode !== undefined) metadata.keycode = raw.keycode
  }
  if (raw.kind === 'scroll') {
    check(errors, is_int(raw.dx), 'scroll dx must be an integer')
    check(errors, is_int(raw.dy), 'scroll dy must be an integer')
    Object.assign(metadata, { dx: raw.dx, dy: raw.dy })
    optional_int(errors, raw.x, 'scroll x')
    optional_int(errors, raw.y, 'scroll y')
    if (raw.x !== undefined) metadata.x = raw.x
    if (raw.y !== undefined) metadata.y = raw.y
  }
  if (raw.kind === 'focus') {
    check(errors, typeof raw.focused === 'boolean', 'focus focused must be a boolean')
    metadata.focused = raw.focused
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata }
}

const validate_caps_message = (raw, keys) => {
  const errors = []
  check(errors, is_int(raw.proto) && raw.proto >= 1, 'proto must be a positive integer')
  check(errors, is_text(raw.id), 'id must be a non-empty string')
  check(errors, is_text(raw.display), 'display must be a non-empty string')
  const caps = caps_of(raw.caps)
  if (keys.nonce) check(errors, is_text(raw.nonce), 'nonce must be a non-empty string')
  if (keys.proof) check(errors, is_text(raw.proof), 'proof must be a non-empty string')
  errors.push(...caps.errors)
  if (errors.length > 0) return { ok: false, errors }
  const metadata = { proto: raw.proto, id: raw.id, display: raw.display, caps: caps.value }
  if (keys.nonce) metadata.nonce = raw.nonce
  if (keys.proof) metadata.proof = raw.proof
  return { ok: true, metadata }
}

const validate_simple_ack = (raw) => {
  const errors = []
  check(errors, is_window_id(raw.window), 'window must be a host/display/0xid window id')
  check(errors, is_uint(raw.serial), 'serial must be a non-negative integer')
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: { window: raw.window, serial: raw.serial } }
}

const validate_clipboard = (raw, type) => {
  const errors = []
  check(errors, SELECTIONS.includes(raw.selection), `selection must be one of ${SELECTIONS.join(', ')}`)
  if (type === 'offer') {
    const mimes = strings_of(raw.mimes, 'mimes', { required: true })
    errors.push(...mimes.errors)
    return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: { selection: raw.selection, mimes: mimes.value } }
  }
  check(errors, is_text(raw.mime), 'mime must be a non-empty string')
  if (type === 'data') check(errors, typeof raw.data === 'string', 'data must be a string')
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    metadata: type === 'data'
      ? { selection: raw.selection, mime: raw.mime, data: raw.data }
      : { selection: raw.selection, mime: raw.mime },
  }
}

const validate_hello = (raw) => validate_caps_message(raw, { nonce: true })
const validate_challenge = (raw) => {
  const errors = []
  check(errors, is_text(raw.nonce), 'nonce must be a non-empty string')
  check(errors, is_text(raw.proof), 'proof must be a non-empty string')
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: { nonce: raw.nonce, proof: raw.proof } }
}
const validate_error = (raw) => {
  const errors = []
  check(errors, is_text(raw.message), 'message must be a non-empty string')
  check(errors, raw.code === undefined || is_text(raw.code), 'code must be a non-empty string')
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: { code: raw.code ?? 'error', message: raw.message } }
}
const validate_window_list = (raw) => {
  if (!Array.isArray(raw.windows)) return { ok: false, errors: ['windows must be an array'] }
  const errors = []
  const windows = []
  raw.windows.forEach((item, index) => {
    const checked = validate_window_meta(item)
    if (!checked.ok) errors.push(...checked.errors.map((error) => `windows[${index}]: ${error}`))
    else windows.push(checked.window)
  })
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: { windows } }
}
const validate_window = (raw) => {
  const errors = []
  check(errors, WINDOW_ACTIONS.includes(raw.action), `action must be one of ${WINDOW_ACTIONS.join(', ')}`)
  const window = validate_window_meta(raw.window)
  if (!window.ok) errors.push(...window.errors.map((error) => `window: ${error}`))
  return errors.length > 0 ? { ok: false, errors } : { ok: true, metadata: { action: raw.action, window: window.window } }
}
const validate_subscribe = (raw) => {
  const errors = []
  check(errors, is_window_id(raw.window), 'window must be a host/display/0xid window id')
  check(errors, raw.mode === undefined || SUBSCRIPTION_MODES.includes(raw.mode), `mode must be one of ${SUBSCRIPTION_MODES.join(', ')}`)
  check(errors, raw.clipboard === undefined || typeof raw.clipboard === 'boolean', 'clipboard must be a boolean')
  return errors.length > 0
    ? { ok: false, errors }
    : { ok: true, metadata: { window: raw.window, mode: raw.mode ?? 'mirror', clipboard: raw.clipboard === true } }
}
const validate_unsubscribe = (raw) =>
  is_window_id(raw.window)
    ? { ok: true, metadata: { window: raw.window } }
    : { ok: false, errors: ['window must be a host/display/0xid window id'] }
const validate_ping = (raw) =>
  raw.id === undefined || is_uint(raw.id) ? { ok: true, metadata: { id: raw.id ?? 0 } } : { ok: false, errors: ['id must be a non-negative integer'] }

const METADATA_VALIDATORS = new Map([
  [MESSAGE_TYPES.HELLO, validate_hello],
  [MESSAGE_TYPES.CHALLENGE, validate_challenge],
  [MESSAGE_TYPES.AUTH, validate_challenge],
  [MESSAGE_TYPES.WELCOME, (raw) => validate_caps_message(raw, {})],
  [MESSAGE_TYPES.ERROR, validate_error],
  [MESSAGE_TYPES.WINDOW_LIST, validate_window_list],
  [MESSAGE_TYPES.WINDOW, validate_window],
  [MESSAGE_TYPES.SUBSCRIBE, validate_subscribe],
  [MESSAGE_TYPES.UNSUBSCRIBE, validate_unsubscribe],
  [MESSAGE_TYPES.WINDOW_ACK, validate_simple_ack],
  [MESSAGE_TYPES.PAINT_ACK, validate_simple_ack],
  [MESSAGE_TYPES.INPUT, validate_input],
  [MESSAGE_TYPES.CLIPBOARD_OFFER, (raw) => validate_clipboard(raw, 'offer')],
  [MESSAGE_TYPES.CLIPBOARD_REQUEST, (raw) => validate_clipboard(raw, 'request')],
  [MESSAGE_TYPES.CLIPBOARD_DATA, (raw) => validate_clipboard(raw, 'data')],
  [MESSAGE_TYPES.PING, validate_ping],
  [MESSAGE_TYPES.PONG, validate_ping],
])

const validate_frame_message = (raw, payload, encoding) => {
  const meta = validate_frame_meta(raw)
  if (!meta.ok) return meta
  const expected = frame_payload_bytes(meta.metadata.rects)
  if (encoding === ENCODING_RAW && payload.length !== expected) {
    return { ok: false, errors: [`frame payload must be ${expected} bytes for its rects`] }
  }
  if (encoding === ENCODING_DEFLATE_RAW && expected === 0 && payload.length !== 0) {
    return { ok: false, errors: ['empty frame rects must have an empty payload'] }
  }
  return meta
}

export const parse_message = (raw) => {
  if (!is_object(raw)) return { ok: false, errors: ['message must be an object'] }
  if (!Object.prototype.hasOwnProperty.call(TYPE_NAMES, raw.type)) return { ok: false, errors: [`unknown message type ${JSON.stringify(raw.type)}`] }
  if (!is_object(raw.metadata)) return { ok: false, errors: ['message metadata must be an object'] }
  const payload = bytes_of(raw.payload)
  if (payload === null) return { ok: false, errors: ['message payload must be bytes'] }
  const encoding = raw.encoding ?? ENCODING_RAW
  if (!ENCODINGS.includes(encoding)) return { ok: false, errors: [`unknown payload encoding ${JSON.stringify(encoding)}`] }
  if (raw.type !== MESSAGE_TYPES.FRAME && payload.length > 0) {
    return { ok: false, errors: [`${TYPE_NAMES[raw.type]} messages must have an empty payload`] }
  }
  const checked = raw.type === MESSAGE_TYPES.FRAME
    ? validate_frame_message(raw.metadata, payload, encoding)
    : METADATA_VALIDATORS.get(raw.type)(raw.metadata)
  if (!checked.ok) return checked
  return { ok: true, message: { type: raw.type, metadata: checked.metadata, payload, encoding } }
}

const message = (type, metadata, payload = EMPTY_PAYLOAD, encoding = ENCODING_RAW) => ({ type, metadata, payload, encoding })

export const hello = ({ proto = PROTOCOL_VERSION, id, display, nonce, caps = [] } = {}) =>
  message(MESSAGE_TYPES.HELLO, { proto, id, display, nonce, caps: [...caps] })
export const challenge = ({ nonce, proof } = {}) => message(MESSAGE_TYPES.CHALLENGE, { nonce, proof })
export const auth = ({ nonce, proof } = {}) => message(MESSAGE_TYPES.AUTH, { nonce, proof })
export const welcome = ({ proto = PROTOCOL_VERSION, id, display, caps = [] } = {}) =>
  message(MESSAGE_TYPES.WELCOME, { proto, id, display, caps: [...caps] })
export const error_message = ({ code = 'error', message: text } = {}) => message(MESSAGE_TYPES.ERROR, { code, message: text })
export const window_list = ({ windows = [] } = {}) => message(MESSAGE_TYPES.WINDOW_LIST, { windows })
export const window_message = ({ action = 'update', window } = {}) => message(MESSAGE_TYPES.WINDOW, { action, window })
export const subscribe = ({ window, mode = 'mirror', clipboard = false } = {}) =>
  message(MESSAGE_TYPES.SUBSCRIBE, { window, mode, clipboard })
export const unsubscribe = ({ window } = {}) => message(MESSAGE_TYPES.UNSUBSCRIBE, { window })
export const frame = ({
  window, serial, width, height, format = 'bgra8888', full = false, rects, payload = EMPTY_PAYLOAD, encoding = ENCODING_RAW,
} = {}) => {
  const chosen = rects ?? (full ? [{ x: 0, y: 0, w: width, h: height }] : [])
  return message(MESSAGE_TYPES.FRAME, { window, serial, width, height, format, full, rects: chosen }, payload, encoding)
}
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
