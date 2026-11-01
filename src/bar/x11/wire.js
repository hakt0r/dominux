const OP = Object.freeze({
  create_window: 1,
  map_window: 8,
  intern_atom: 16,
  change_property: 18,
  get_input_focus: 43,
  create_gc: 55,
  put_image: 72,
  no_operation: 127,
})

const WINDOW_CLASS_INPUT_OUTPUT = 1
const FORMAT_ZPIXMAP = 2
const CW_BACK_PIXEL = 0x0002
const SETUP_MAGIC = 0x6c
const SETUP_VERSION = 11
const MAX_REQUEST_WORDS = 65535

export const pad4 = (length) => (4 - (length & 3)) & 3

export const request_length = (words) => Math.max(1, words) * 4

export const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

export const u16_at = (bytes, offset) => view_of(bytes).getUint16(offset, true)
export const u32_at = (bytes, offset) => view_of(bytes).getUint32(offset, true)
export const i16_at = (bytes, offset) => view_of(bytes).getInt16(offset, true)

const u16 = (value) => {
  const bytes = new Uint8Array(2)
  view_of(bytes).setUint16(0, value & 0xffff, true)
  return bytes
}

const i16 = (value) => {
  const bytes = new Uint8Array(2)
  view_of(bytes).setInt16(0, value, true)
  return bytes
}

const u32 = (value) => {
  const bytes = new Uint8Array(4)
  view_of(bytes).setUint32(0, value >>> 0, true)
  return bytes
}

const request = (opcode, data, body) => {
  const length = (4 + body.length + 3) & ~3
  const bytes = new Uint8Array(length)
  const view = view_of(bytes)
  view.setUint8(0, opcode)
  view.setUint8(1, data)
  view.setUint16(2, length >> 2, true)
  bytes.set(body, 4)
  return bytes
}

export const setup_request = () => {
  const bytes = new Uint8Array(12)
  const view = view_of(bytes)
  view.setUint8(0, SETUP_MAGIC)
  view.setUint16(2, SETUP_VERSION, true)
  return bytes
}

export const parse_setup = (reply) => {
  if (reply[0] !== 1) throw new Error('dominux bar: the server rejected the connection setup')
  if (reply.length < 40) throw new Error('dominux bar: the connection setup is truncated')
  const vendor_length = u16_at(reply, 24)
  const formats = reply[29]
  const after_vendor = 40 + vendor_length + pad4(vendor_length)
  const screen = after_vendor + formats * 8
  if (reply[28] < 1) throw new Error('dominux bar: the server advertises no screens')
  return {
    id_base: u32_at(reply, 12),
    id_mask: u32_at(reply, 16),
    max_request: u16_at(reply, 26) || MAX_REQUEST_WORDS,
    root: u32_at(reply, screen),
    width: u16_at(reply, screen + 20),
    height: u16_at(reply, screen + 22),
    depth: reply[screen + 38],
  }
}

export const create_window = ({ window, parent, x = 0, y = 0, width, height, border = 0, background = 0 }) =>
  request(OP.create_window, 0, concat([
    u32(window), u32(parent), i16(x), i16(y), u16(width), u16(height), u16(border),
    u16(WINDOW_CLASS_INPUT_OUTPUT), u32(0), u32(CW_BACK_PIXEL), u32(background),
  ]))

export const map_window = (window) => request(OP.map_window, 0, u32(window))

export const create_gc = (gc, drawable) => request(OP.create_gc, 0, concat([u32(gc), u32(drawable), u32(0)]))

export const intern_atom = (name) => {
  const bytes = new TextEncoder().encode(name)
  return request(OP.intern_atom, 0, concat([u16(bytes.length), u16(0), bytes, new Uint8Array(pad4(bytes.length))]))
}

export const change_property_string = (window, property, type, text) => {
  const bytes = new TextEncoder().encode(text)
  return request(OP.change_property, 0, concat([
    u32(window), u32(property), u32(type),
    new Uint8Array([8, 0, 0, 0]), u32(bytes.length), bytes, new Uint8Array(pad4(bytes.length)),
  ]))
}

export const change_property_u32 = (window, property, type, values) =>
  request(OP.change_property, 0, concat([
    u32(window), u32(property), u32(type),
    new Uint8Array([32, 0, 0, 0]), u32(values.length), ...values.map(u32),
  ]))

export const get_input_focus = () => request(OP.get_input_focus, 0, new Uint8Array(0))

export const put_image = ({ drawable, gc, width, height, dst_y, depth, bytes }) =>
  request(OP.put_image, FORMAT_ZPIXMAP, concat([
    u32(drawable), u32(gc), u16(width), u16(height), i16(0), i16(dst_y),
    new Uint8Array([0, depth, 0, 0]), bytes,
  ]))
