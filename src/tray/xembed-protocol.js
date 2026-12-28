export const XEMBED = Object.freeze({
  EMBEDDED_NOTIFY: 0,
  WINDOW_ACTIVATE: 1,
  WINDOW_DEACTIVATE: 2,
  REQUEST_FOCUS: 3,
  FOCUS_IN: 4,
  FOCUS_OUT: 5,
  FOCUS_NEXT: 6,
  FOCUS_PREV: 7,
  GRAB_KEY: 8,
  UNGRAB_KEY: 9,
  MODALITY_ON: 10,
  MODALITY_OFF: 11,
  REGISTER_ACCELERATOR: 12,
  UNREGISTER_ACCELERATOR: 13,
  ACTIVATE_ACCELERATOR: 14,
})
export const FOCUS = Object.freeze({ CURRENT: 0, FIRST: 1, LAST: 2 })
export const MODIFIER = Object.freeze({ SHIFT: 1, CONTROL: 2, ALT: 4, SUPER: 8, HYPER: 16 })
export const ACCELERATOR_FLAG = Object.freeze({ OVERLOADED: 1 })
export const OPCODE = Object.freeze({ REQUEST_DOCK: 0, BEGIN_MESSAGE: 1, CANCEL_MESSAGE: 2 })
export const XEMBED_INFO = Object.freeze({ VERSION: 0, MAPPED: 1, MAPPED_BIT: 1, ORIENTATION_HORIZONTAL: 0 })
export const EVENT = Object.freeze({
  FOCUS_IN: 9,
  FOCUS_OUT: 10,
  DESTROY_NOTIFY: 17,
  UNMAP_NOTIFY: 18,
  MAP_NOTIFY: 19,
  REPARENT_NOTIFY: 21,
  PROPERTY_NOTIFY: 28,
  SELECTION_CLEAR: 29,
  CLIENT_MESSAGE: 33,
})
export const REPARENT_NOTIFY = EVENT.REPARENT_NOTIFY
export const SELECTION_CLEAR = EVENT.SELECTION_CLEAR
const XEMBED_FLAG_MASK = XEMBED_INFO.MAPPED_BIT
export const integer = (value, fallback = 0) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback
}
export const xembed_info_values = ({ version = XEMBED_INFO.VERSION, flags = 0, mapped = false } = {}) => [
  integer(version),
  (integer(flags) & ~XEMBED_FLAG_MASK) |
  (mapped === true || (integer(flags) & XEMBED_INFO.MAPPED) !== 0 ? XEMBED_INFO.MAPPED : 0),
]
export const parse_xembed_info = (value) => {
  if (value === null || value === undefined) {
    return Object.freeze({ version: 0, flags: XEMBED_INFO.MAPPED, mapped: true, present: false })
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return Object.freeze({ version: 0, flags: XEMBED_INFO.MAPPED, mapped: true, present: false })
    }
    const version = integer(value[0])
    const flags = integer(value[1], XEMBED_INFO.MAPPED)
    return Object.freeze({ version, flags, mapped: (flags & XEMBED_INFO.MAPPED) !== 0, present: true })
  }
  if (typeof value === 'object') {
    if (Array.isArray(value.values)) return parse_xembed_info(value.values)
    const version = integer(value.version)
    const flags = value.flags === undefined ? (value.mapped === false ? 0 : XEMBED_INFO.MAPPED) : integer(value.flags)
    return Object.freeze({
      version,
      flags,
      mapped: value.mapped === undefined ? (flags & XEMBED_INFO.MAPPED) !== 0 : value.mapped === true,
      present: value.present !== false,
    })
  }
  return null
}
export const xembed_data = (
  { timestamp = 0, opcode = 0, detail = 0, data1 = 0, data2 = 0 } = {},
) => [integer(timestamp), integer(opcode), integer(detail), integer(data1), integer(data2)]
export const parse_xembed_message = (data) => {
  if (!Array.isArray(data) || data.length < 5) return null
  return Object.freeze({
    timestamp: integer(data[0]),
    opcode: integer(data[1]),
    detail: integer(data[2]),
    data1: integer(data[3]),
    data2: integer(data[4]),
  })
}
const message = (opcode, { detail = 0, data1 = 0, data2 = 0 } = {}) => (options = {}) =>
  xembed_data({
    timestamp: options.timestamp ?? 0,
    opcode,
    detail: options.detail ?? detail,
    data1: options.data1 ?? data1,
    data2: options.data2 ?? data2,
  })
export const embedded_notify = ({ timestamp = 0, embedder = 0, version = XEMBED_INFO.VERSION } = {}) =>
  xembed_data({ timestamp, opcode: XEMBED.EMBEDDED_NOTIFY, detail: 0, data1: embedder, data2: version })
export const window_activate = message(XEMBED.WINDOW_ACTIVATE)
export const window_deactivate = message(XEMBED.WINDOW_DEACTIVATE)
export const request_focus = message(XEMBED.REQUEST_FOCUS)
export const focus_message = ({ timestamp = 0, kind = XEMBED.FOCUS_IN, detail = FOCUS.CURRENT } = {}) =>
  xembed_data({ timestamp, opcode: kind, detail })
export const focus_in = message(XEMBED.FOCUS_IN, { detail: FOCUS.CURRENT })
export const focus_out = message(XEMBED.FOCUS_OUT)
export const focus_next = message(XEMBED.FOCUS_NEXT)
export const focus_prev = message(XEMBED.FOCUS_PREV)
export const grab_key = ({ timestamp = 0, keycode = 0 } = {}) =>
  xembed_data({ timestamp, opcode: XEMBED.GRAB_KEY, data1: keycode })
export const ungrab_key = ({ timestamp = 0, keycode = 0 } = {}) =>
  xembed_data({ timestamp, opcode: XEMBED.UNGRAB_KEY, data1: keycode })
export const modality_on = message(XEMBED.MODALITY_ON)
export const modality_off = message(XEMBED.MODALITY_OFF)
export const register_accelerator = ({ timestamp = 0, id = 0, keysym = 0, modifiers = 0 } = {}) =>
  xembed_data({ timestamp, opcode: XEMBED.REGISTER_ACCELERATOR, detail: id, data1: keysym, data2: modifiers })
export const unregister_accelerator = ({ timestamp = 0, id = 0 } = {}) =>
  xembed_data({ timestamp, opcode: XEMBED.UNREGISTER_ACCELERATOR, detail: id })
export const activate_accelerator = ({ timestamp = 0, id = 0, flags = 0 } = {}) =>
  xembed_data({ timestamp, opcode: XEMBED.ACTIVATE_ACCELERATOR, detail: id, data1: flags })
const tray_event = (event, atoms, message_type) =>
  event === null || event === undefined || event.type !== EVENT.CLIENT_MESSAGE ||
    event.message_type !== atoms[message_type]
    ? null
    : event
export const tray_request = (event, atoms = {}) => {
  const match = tray_event(event, atoms, '_NET_SYSTEM_TRAY_OPCODE')
  return match === null ? null : { opcode: event.data?.[1] ?? 0, window: event.data?.[2] ?? 0 }
}
export const tray_opcode_message = (event, atoms = {}) => {
  const match = tray_event(event, atoms, '_NET_SYSTEM_TRAY_OPCODE')
  if (match === null) return null
  const data = event.data ?? []
  return Object.freeze({
    timestamp: integer(data[0]),
    opcode: integer(data[1]),
    window: integer(data[2]),
    data1: integer(data[3]),
    data2: integer(data[4]),
  })
}
export const tray_message_data = (event, atoms = {}) => {
  const match = tray_event(event, atoms, '_NET_SYSTEM_TRAY_MESSAGE_DATA')
  if (match === null) return null
  return Object.freeze({
    window: integer(event.window),
    bytes: Array.from(event.data ?? [], (value) => integer(value) & 0xff),
  })
}

export const tray_balloon_opcode = (
  { timestamp = 0, timeout = 0, length = 0, id = 0 } = {},
) => [integer(timestamp), OPCODE.BEGIN_MESSAGE, integer(timeout), integer(length), integer(id)]
export const tray_cancel_opcode = (
  { timestamp = 0, id = 0 } = {},
) => [integer(timestamp), OPCODE.CANCEL_MESSAGE, integer(id), 0, 0]
export const tray_message_data_chunks = (text = '', size = 20) => {
  const bytes = new TextEncoder().encode(String(text))
  const chunks = []
  for (let offset = 0; offset < bytes.length; offset += size) {
    chunks.push(Array.from(bytes.subarray(offset, offset + size)))
  }
  return chunks
}
export const xembed_request = (event, atoms = {}) => {
  const match = tray_event(event, atoms, '_XEMBED')
  return match === null ? null : parse_xembed_message(event.data)
}
