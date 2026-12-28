// events — decode the fixed dxwl_event wire record into a plain JS record.

// Wire contract: mirrors `dxwl_event` in native/wayland.h exactly. Five i32,
// four u32, one fd and a 256-byte text tail; do not reorder or pad a field.
export const EVENT_OFFSETS = Object.freeze({
  type: 0,
  a: 4,
  b: 8,
  c: 12,
  d: 16,
  width: 20,
  height: 24,
  stride: 28,
  format: 32,
  fd: 36,
  text: 40,
})

export const DXWL_TEXT = 256
export const EVENT_BYTES = EVENT_OFFSETS.text + DXWL_TEXT

export const EVENT_TYPES = Object.freeze({
  CLIENT_ADD: 1,
  CLIENT_DEL: 2,
  SEAT: 3,
  SURFACE_NEW: 4,
  SURFACE_DEL: 5,
  TOPLEVEL: 6,
  TITLE: 7,
  BUFFER: 8,
  COMMIT: 9,
  FRAME: 10,
  BUFFER_GONE: 11,
  POINTER: 12,
  KEYBOARD: 13,
  PING: 14,
  ERROR: 15,
  SUBSURFACE: 16,
  SUBSURFACE_PLACE: 17,
  POPUP: 18,
  POPUP_DONE: 19,
  DATA_OFFER: 20,
  DATA_OFFER_DONE: 21,
  SELECTION: 22,
  DATA_SEND: 23,
  DATA_CANCELLED: 24,
  PRESENTATION: 25,
  CURSOR: 26,
  MIN_SIZE: 27,
  MAX_SIZE: 28,
  SET_PARENT: 29,
  WINDOW_ACTION: 30,
  POPUP_GRAB: 31,
  WINDOW_GEOMETRY: 32,
  BUFFER_SCALE: 33,
  BUFFER_TRANSFORM: 34,
  SURFACE_OFFSET: 35,
  VIEWPORT_SOURCE: 36,
  VIEWPORT_DEST: 37,
  DAMAGE: 38,
  DAMAGE_BUFFER: 39,
  REGION_RESET: 40,
  REGION_RECT: 41,
  POPUP_REPOSITION: 42,
  ACK_CONFIGURE: 43,
  TEXT_INPUT_ENTER: 44,
  TEXT_INPUT_LEAVE: 45,
  TEXT_INPUT_STATE: 46,
  TEXT_INPUT_SURROUND: 47,
  TEXT_INPUT_CURSOR: 48,
  TEXT_INPUT_DESTROY: 49,
  INPUT_METHOD: 50,
  IME_COMMIT: 51,
  IME_PREEDIT: 52,
  IME_DELETE: 53,
  IME_COMMIT_APPLIED: 54,
  IME_GRAB: 55,
  INPUT_POPUP: 56,
  INPUT_POPUP_RECT: 57,
  ACTIVATION_TOKEN: 58,
  ACTIVATE: 59,
  TOPLEVEL_ICON: 60,
  TOPLEVEL_ICON_NAME: 61,
  IDLE_INHIBIT: 62,
  IDLE_NOTIFICATION: 63,
  IDLE_NOTIFICATION_DEL: 64,
  INPUT_PANEL: 65,
  VIRTUAL_KEYBOARD: 66,
  VK_KEY: 67,
  VK_MODS: 68,
  VK_KEYMAP: 69,
  TEXT_INPUT_COMMIT: 70,
  POINTER_CONSTRAINT: 71,
  CONSTRAINT_REGION: 72,
  CONSTRAINT_HINT: 73,
  CONSTRAINT_DEL: 74,
  SYNC_ACQUIRE: 75,
  SYNC_RELEASE: 76,
  PRIMARY_OFFER: 77,
  PRIMARY_OFFER_DONE: 78,
  PRIMARY_SELECTION: 79,
  PRIMARY_SEND: 80,
  PRIMARY_CANCELLED: 81,
  DRAG_START: 82,
  DRAG_ENTER: 83,
  DRAG_MOTION: 84,
  DRAG_LEAVE: 85,
  DRAG_DROP: 86,
  DRAG_ACCEPT: 87,
  DRAG_TARGET_ACTIONS: 88,
  DRAG_TARGET_FINISH: 89,
  DRAG_FINISH: 90,
  DRAG_CANCELLED: 91,
  CURSOR_SHAPE: 92,
  CAPTURE_SESSION: 93,
  CAPTURE_FRAME: 94,
  CAPTURE_CANCEL: 95,
  LAYER_CREATE: 96,
  LAYER_SIZE: 97,
  LAYER_ANCHOR: 98,
  LAYER_EXCLUSIVE: 99,
  LAYER_MARGIN: 100,
  LAYER_LAYER: 101,
  LAYER_KEYBOARD: 102,
  LAYER_MAP: 103,
  LAYER_UNMAP: 104,
  SCREENCOPY_FRAME: 105,
  SCREENCOPY_COPY: 106,
})

export const WINDOW_ACTIONS = Object.freeze({
  MAXIMIZE: 1,
  UNSET_MAXIMIZE: 2,
  FULLSCREEN: 3,
  UNSET_FULLSCREEN: 4,
  MINIMIZE: 5,
  MOVE: 6,
  RESIZE: 7,
  SHOW_MENU: 8,
})

export const REGION_KINDS = Object.freeze({ INPUT: 0, OPAQUE: 1 })

export const CONSTRAINT_KINDS = Object.freeze({ LOCK: 1, CONFINE: 2 })
export const CONSTRAINT_LIFETIMES = Object.freeze({ ONESHOT: 1, PERSISTENT: 2 })
export const SEAT_CAPABILITIES = Object.freeze({ POINTER: 1, KEYBOARD: 2, TOUCH: 4 })

export const TRANSFORMS = Object.freeze({ NORMAL: 0, 90: 1, 180: 2, 270: 3 })

export const DND_ACTIONS = Object.freeze({ NONE: 0, COPY: 1, MOVE: 2, ASK: 4, LINK: 128 })

export const LAYER_ANCHORS = Object.freeze({ TOP: 1, BOTTOM: 2, LEFT: 4, RIGHT: 8 })

export const LAYER_NAMES = Object.freeze({ BACKGROUND: 0, BOTTOM: 1, TOP: 2, OVERLAY: 3 })

export const LAYER_KEYBOARD = Object.freeze({ NONE: 0, EXCLUSIVE: 1, ON_DEMAND: 2 })

const KNOWN_TYPES = new Set(Object.values(EVENT_TYPES))

export const is_known_event = (type) => KNOWN_TYPES.has(type)

const text_of = (bytes) => {
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

export const parse_event = (bytes) => {
  if (bytes.byteLength < EVENT_BYTES) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const signed = (offset) => view.getInt32(offset, true)
  const unsigned = (offset) => view.getUint32(offset, true)
  return {
    type: signed(EVENT_OFFSETS.type),
    a: signed(EVENT_OFFSETS.a),
    b: signed(EVENT_OFFSETS.b),
    c: signed(EVENT_OFFSETS.c),
    d: signed(EVENT_OFFSETS.d),
    width: unsigned(EVENT_OFFSETS.width),
    height: unsigned(EVENT_OFFSETS.height),
    stride: unsigned(EVENT_OFFSETS.stride),
    format: unsigned(EVENT_OFFSETS.format),
    fd: signed(EVENT_OFFSETS.fd),
    text: text_of(bytes.subarray(EVENT_OFFSETS.text, EVENT_OFFSETS.text + DXWL_TEXT)),
  }
}
