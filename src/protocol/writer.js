// writer — a growable little/big-endian packet builder.

const encoder = new TextEncoder()
const INITIAL = 256

/**
 * Create a writer. `little` follows the connection's byte order so replies and
 * events match what the client asked for during setup.
 */
export const writer = ({ little = true, size = INITIAL } = {}) => {
  let buffer = new Uint8Array(size)
  let view = new DataView(buffer.buffer)
  let position = 0

  const ensure = (count) => {
    if (position + count <= buffer.length) return
    let next = buffer.length * 2
    while (next < position + count) next *= 2
    const grown = new Uint8Array(next)
    grown.set(buffer.subarray(0, position))
    buffer = grown
    view = new DataView(buffer.buffer)
  }

  const align = () => {
    const pad = (4 - (position & 3)) & 3
    for (let i = 0; i < pad; i++) api.u8(0)
  }

  const api = {
    get length() {
      return position
    },
    set length(value) {
      position = value
    },
    get little() {
      return little
    },
    u8(value) {
      ensure(1)
      view.setUint8(position, value & 0xff)
      position += 1
      return api
    },
    i8(value) {
      ensure(1)
      view.setInt8(position, value)
      position += 1
      return api
    },
    u16(value) {
      ensure(2)
      view.setUint16(position, value & 0xffff, little)
      position += 2
      return api
    },
    i16(value) {
      ensure(2)
      view.setInt16(position, value, little)
      position += 2
      return api
    },
    u32(value) {
      ensure(4)
      view.setUint32(position, value >>> 0, little)
      position += 4
      return api
    },
    i32(value) {
      ensure(4)
      view.setInt32(position, value | 0, little)
      position += 4
      return api
    },
    bytes(data) {
      ensure(data.length)
      buffer.set(data, position)
      position += data.length
      return api
    },
    string8(value) {
      return api.bytes(encoder.encode(value))
    },
    pad(count = 1) {
      ensure(count)
      buffer.fill(0, position, position + count)
      position += count
      return api
    },
    align,
    patch_u16(offset, value) {
      view.setUint16(offset, value & 0xffff, little)
      return api
    },
    patch_u32(offset, value) {
      view.setUint32(offset, value >>> 0, little)
      return api
    },
    at(offset) {
      return view.getUint8(offset)
    },
    finish() {
      return buffer.slice(0, position)
    },
  }

  return api
}

/** A request header is 4 bytes: opcode, data, length-in-words. */
export const request_header = (w, opcode, data = 0) => {
  w.u8(opcode)
  w.u8(data)
  const length_at = w.length
  w.u16(0)
  return length_at
}

/** Patch a request's length field once its body is written. X11 counts the
 * 4-byte header in the length, so the value is the whole request in words. */
export const finish_request = (w, length_at) => {
  w.patch_u16(length_at, w.length / 4)
  return w.finish()
}

/** A reply header is 8 bytes: type, data, sequence, length. The remaining 24
 * bytes of the slot belong to the reply body, so callers write their fields
 * from here and finish_reply pads the slot to 32 bytes. */
export const reply_header = (w, data = 0, sequence = 0) => {
  w.u8(1).u8(data).u16(sequence)
  const length_at = w.length
  w.u32(0)
  return length_at
}

export const finish_reply = (w, length_at) => {
  w.align()
  while (w.length < 32) w.pad(1)
  w.patch_u32(length_at, w.length / 4 - 8)
  return w.finish()
}

/** A core event header is 32 bytes; `detail` occupies the second byte. */
export const event_header = (w, code, detail = 0, sequence = 0) => {
  w.u8(code).u8(detail).u16(sequence).u32(0)
  return w
}

export const finish_event = (w) => {
  while (w.length < 32) w.pad(1)
  return w.finish()
}
