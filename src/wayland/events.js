// events — decode the fixed dxwl_event wire record into a plain JS record.

import { readMemory } from 'rt:ffi'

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
})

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

export const decode_event = async (pointer) => parse_event(await readMemory(pointer, EVENT_BYTES))
