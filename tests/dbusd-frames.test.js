import { assert, test } from 'test:runner'
import { decode_body } from '../src/dbus/codec.js'
import {
  DEFAULT_MAX_MESSAGE_LENGTH,
  MAX_MESSAGE_LENGTH,
  message_length,
  parse_message,
  peek_header,
  replace_sender,
  resolve_max_length,
} from '../src/dbus/message.js'

const ENCODER = new TextEncoder()
const align8 = (value) => Math.ceil(value / 8) * 8

const string_entry = (code, signature, text, littleEndian = true) => {
  const body = ENCODER.encode(text)
  const out = new Uint8Array(9 + body.length)
  out[0] = code
  out[1] = 1
  out[2] = signature.charCodeAt(0)
  out[3] = 0
  new DataView(out.buffer).setUint32(4, body.length, littleEndian)
  out.set(body, 8)
  out[body.length + 8] = 0
  return out
}

const u32_entry = (code, value, littleEndian = true) => {
  const out = new Uint8Array(8)
  out[0] = code
  out[1] = 1
  out[2] = 0x75
  out[3] = 0
  new DataView(out.buffer).setUint32(4, value, littleEndian)
  return out
}

const signature_entry = (code, text, littleEndian = true) => {
  const body = ENCODER.encode(text)
  const out = new Uint8Array(6 + body.length)
  out[0] = code
  out[1] = 1
  out[2] = 0x67
  out[3] = 0
  out[4] = body.length
  out.set(body, 5)
  out[body.length + 5] = 0
  return out
}

const pack_fields = (entries) => {
  const chunks = []
  let length = 0
  for (const entry of entries) {
    const pad = (8 - (length % 8)) % 8
    if (pad > 0) {
      chunks.push(new Uint8Array(pad))
      length += pad
    }
    chunks.push(entry)
    length += entry.length
  }
  const out = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const raw_message = (options = {}) => {
  const {
    littleEndian = true,
    type = 1,
    flags = 0,
    version = 1,
    serial = 1,
    entries = [],
    body = new Uint8Array(0),
  } = options
  const fields = pack_fields(entries)
  const bodyStart = align8(16 + fields.length)
  const out = new Uint8Array(bodyStart + body.length)
  const view = new DataView(out.buffer)
  out[0] = littleEndian ? 0x6c : 0x42
  out[1] = type
  out[2] = flags
  out[3] = version
  view.setUint32(4, body.length, littleEndian)
  view.setUint32(8, serial, littleEndian)
  view.setUint32(12, fields.length, littleEndian)
  out.set(fields, 16)
  out.set(body, bodyStart)
  return out
}

const header_only = (options = {}) => {
  const out = new Uint8Array(16)
  const view = new DataView(out.buffer)
  const { littleEndian = true, type = 1, flags = 0, version = 1, serial = 1, bodyLength = 0, fieldsLength = 0 } =
    options
  out[0] = littleEndian ? 0x6c : 0x42
  out[1] = type
  out[2] = flags
  out[3] = version
  view.setUint32(4, bodyLength, littleEndian)
  view.setUint32(8, serial, littleEndian)
  view.setUint32(12, fieldsLength, littleEndian)
  return out
}

const string_body = (text, littleEndian = true) => {
  const bytes = ENCODER.encode(text)
  const out = new Uint8Array(4 + bytes.length + 1)
  new DataView(out.buffer).setUint32(0, bytes.length, littleEndian)
  out.set(bytes, 4)
  return out
}

const contains = (haystack, needle) => {
  outer: for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    for (let index = 0; index < needle.length; index += 1) {
      if (haystack[start + index] !== needle[index]) continue outer
    }
    return true
  }
  return false
}

const valid_call_entries = (littleEndian = true, extra = []) => [
  string_entry(1, 'o', '/a', littleEndian),
  string_entry(3, 's', 'Hi', littleEndian),
  ...extra,
]

await test('a hand-built header peeks type, length, serial and offsets', () => {
  const bytes = raw_message({
    type: 4,
    serial: 9,
    flags: 2,
    entries: valid_call_entries(),
  })
  const header = peek_header(bytes)
  assert.ok(!(header instanceof Error), header?.message)
  assert.equal(header.type, 'signal')
  assert.equal(header.typeCode, 4)
  assert.equal(header.serial, 9)
  assert.equal(header.flags, 2)
  assert.equal(header.version, 1)
  assert.equal(header.littleEndian, true)
  assert.equal(header.totalLength, bytes.length)
  assert.equal(header.bodyOffset, align8(16 + header.fieldsLength))
  assert.equal(message_length(bytes), bytes.length)
})

await test('both endiannesses decode header fields and body', () => {
  for (const littleEndian of [true, false]) {
    const bytes = raw_message({
      littleEndian,
      type: 1,
      serial: 0x01020304,
      entries: [
        string_entry(1, 'o', '/a/b', littleEndian),
        string_entry(3, 's', 'Do', littleEndian),
        signature_entry(8, 's', littleEndian),
      ],
      body: string_body('hello', littleEndian),
    })
    const message = parse_message(bytes)
    assert.ok(!(message instanceof Error), message?.message)
    assert.equal(message.littleEndian, littleEndian)
    assert.equal(message.serial, 0x01020304)
    assert.equal(message.fields.path, '/a/b')
    assert.equal(message.fields.member, 'Do')
    assert.equal(message.signature, 's')
    assert.deepEqual(message.body, ['hello'])
    assert.equal(bytes[0], littleEndian ? 0x6c : 0x42)
  }
})

await test('headers reject bad endianness, type, version, serial and truncation', () => {
  assert.ok(peek_header(new Uint8Array(15)) instanceof Error)
  const bad_order = header_only()
  bad_order[0] = 0x7a
  assert.ok(peek_header(bad_order) instanceof Error)
  const bad_type = header_only()
  bad_type[1] = 0
  assert.ok(peek_header(bad_type) instanceof Error)
  const bad_version = header_only()
  bad_version[3] = 2
  assert.ok(peek_header(bad_version) instanceof Error)
  const zero_serial = header_only()
  new DataView(zero_serial.buffer).setUint32(8, 0, true)
  assert.ok(peek_header(zero_serial) instanceof Error)
  const bytes = raw_message({ entries: valid_call_entries() })
  assert.ok(parse_message(bytes.subarray(0, bytes.length - 1)) instanceof Error)
  assert.ok(parse_message(new Uint8Array(0)) instanceof Error)
})

await test('required and forbidden header fields depend on message type', () => {
  const path = string_entry(1, 'o', '/a')
  const member = string_entry(3, 's', 'Hi')
  const interface_entry = string_entry(2, 's', 'a.b')
  const error_name = string_entry(4, 's', 'a.b.C')
  const reply_serial = u32_entry(5, 7)
  const method_without_member = raw_message({ type: 1, entries: [path] })
  assert.ok(parse_message(method_without_member) instanceof Error)
  const signal_without_interface = raw_message({ type: 4, entries: [path, member] })
  assert.ok(parse_message(signal_without_interface) instanceof Error)
  const signal = raw_message({ type: 4, entries: [path, interface_entry, member] })
  assert.ok(!(parse_message(signal) instanceof Error))
  const return_without_reply = raw_message({ type: 2, entries: [] })
  assert.ok(parse_message(return_without_reply) instanceof Error)
  const valid_return = raw_message({ type: 2, entries: [reply_serial] })
  assert.ok(!(parse_message(valid_return) instanceof Error))
  const return_with_path = raw_message({ type: 2, entries: [reply_serial, path] })
  assert.ok(parse_message(return_with_path) instanceof Error)
  const error_without_name = raw_message({ type: 3, entries: [reply_serial] })
  assert.ok(parse_message(error_without_name) instanceof Error)
  const error_without_reply = raw_message({ type: 3, entries: [error_name] })
  assert.ok(parse_message(error_without_reply) instanceof Error)
  const valid_error = raw_message({ type: 3, entries: [error_name, reply_serial] })
  assert.ok(!(parse_message(valid_error) instanceof Error))
  const error_with_member = raw_message({ type: 3, entries: [error_name, reply_serial, member] })
  assert.ok(parse_message(error_with_member) instanceof Error)
  const call_with_reply = raw_message({ type: 1, entries: [path, member, reply_serial] })
  assert.ok(parse_message(call_with_reply) instanceof Error)
})

await test('header field grammar, duplicates and signatures are validated', () => {
  const member = string_entry(3, 's', 'Hi')
  const valid = raw_message({ entries: valid_call_entries() })
  const duplicate = raw_message({
    entries: [string_entry(1, 'o', '/a'), string_entry(1, 'o', '/a'), member],
  })
  assert.ok(parse_message(duplicate) instanceof Error)
  const wrong_signature = raw_message({
    entries: [string_entry(1, 's', '/a'), member],
  })
  assert.ok(parse_message(wrong_signature) instanceof Error)
  const bad_path = raw_message({ entries: [string_entry(1, 'o', '/a/'), member] })
  assert.ok(parse_message(bad_path) instanceof Error)
  const bad_member = raw_message({ entries: [string_entry(1, 'o', '/a'), string_entry(3, 's', 'a.b')] })
  assert.ok(parse_message(bad_member) instanceof Error)
  const bad_interface = raw_message({
    entries: [string_entry(1, 'o', '/a'), string_entry(2, 's', 'single'), member],
  })
  assert.ok(parse_message(bad_interface) instanceof Error)
  const bad_sender = raw_message({
    entries: [...valid_call_entries(), string_entry(7, 's', 'single')],
  })
  assert.ok(parse_message(bad_sender) instanceof Error)
  const bad_error_name = raw_message({
    type: 3,
    entries: [string_entry(4, 's', 'single'), u32_entry(5, 1)],
  })
  assert.ok(parse_message(bad_error_name) instanceof Error)
  const bad_reply_serial = raw_message({ type: 2, entries: [u32_entry(5, 0)] })
  assert.ok(parse_message(bad_reply_serial) instanceof Error)
  const bad_signature = raw_message({
    entries: [...valid_call_entries(), signature_entry(8, `${'a'.repeat(33)}y`)],
  })
  assert.ok(parse_message(bad_signature) instanceof Error)
  assert.ok(!(parse_message(valid) instanceof Error))
})

await test('message limits are configurable and clamp to the protocol cap', () => {
  assert.equal(DEFAULT_MAX_MESSAGE_LENGTH, 32 * 1024 * 1024)
  assert.equal(MAX_MESSAGE_LENGTH, 1 << 27)
  assert.equal(resolve_max_length(undefined), DEFAULT_MAX_MESSAGE_LENGTH)
  assert.equal(resolve_max_length(1024), 1024)
  assert.equal(resolve_max_length(1 << 30), MAX_MESSAGE_LENGTH)
  assert.equal(resolve_max_length(-5), DEFAULT_MAX_MESSAGE_LENGTH)
  const default_oversize = header_only({ bodyLength: DEFAULT_MAX_MESSAGE_LENGTH })
  assert.ok(peek_header(default_oversize) instanceof Error)
  const protocol_oversize = header_only({ bodyLength: MAX_MESSAGE_LENGTH })
  assert.ok(peek_header(protocol_oversize, { max_length: 1 << 30 }) instanceof Error)
  const boundary = raw_message({ entries: valid_call_entries() })
  assert.ok(!(parse_message(boundary, { max_length: boundary.length }) instanceof Error))
  assert.ok(parse_message(boundary, { max_length: boundary.length - 1 }) instanceof Error)
  assert.ok(peek_header(boundary, { maxLength: boundary.length - 1 }) instanceof Error)
  assert.ok(!(parse_message(boundary, { max_length: 1 << 30 }) instanceof Error))
  assert.equal(message_length(default_oversize), null)
})

await test('parse preserves the raw body bytes and rejects malformed bodies', () => {
  const raw_body = string_body('hé')
  const bytes = raw_message({
    entries: [...valid_call_entries(), signature_entry(8, 's')],
    body: raw_body,
  })
  const message = parse_message(bytes)
  assert.ok(!(message instanceof Error), message?.message)
  assert.deepEqual(message.rawBody, raw_body)
  const invalid_utf8 = raw_message({
    entries: [...valid_call_entries(), signature_entry(8, 's')],
    body: Uint8Array.from([2, 0, 0, 0, 0xff, 0xfe, 0]),
  })
  assert.ok(parse_message(invalid_utf8) instanceof Error)
  const embedded_nul = raw_message({
    entries: [...valid_call_entries(), signature_entry(8, 's')],
    body: Uint8Array.from([3, 0, 0, 0, 0x61, 0x00, 0x62, 0]),
  })
  assert.ok(parse_message(embedded_nul) instanceof Error)
  const missing_nul = raw_message({
    entries: [...valid_call_entries(), signature_entry(8, 's')],
    body: Uint8Array.from([1, 0, 0, 0, 0x61, 0x01]),
  })
  assert.ok(parse_message(missing_nul) instanceof Error)
  const trailing_body = raw_message({
    entries: [...valid_call_entries(), signature_entry(8, 's')],
    body: Uint8Array.from([1, 0, 0, 0, 0x61, 0, 0]),
  })
  assert.ok(parse_message(trailing_body) instanceof Error)
})

await test('codec rejects oversized arrays, bad booleans and deep variants', () => {
  assert.ok(decode_body('ay', Uint8Array.from([1, 0, 0, 4])) instanceof Error)
  assert.ok(decode_body('s', Uint8Array.from([1, 0, 0, 4])) instanceof Error)
  assert.ok(decode_body('b', Uint8Array.from([2, 0, 0, 0])) instanceof Error)
  assert.ok(decode_body('o', string_body('not-a-path')) instanceof Error)
  const wrap_variant = (inner) => {
    const prefix = Uint8Array.from([1, 0x76, 0])
    const out = new Uint8Array(prefix.length + inner.length)
    out.set(prefix)
    out.set(inner, prefix.length)
    return out
  }
  let nested = Uint8Array.from([1, 0x79, 0, 7])
  for (let level = 0; level < 40; level += 1) nested = wrap_variant(nested)
  assert.ok(decode_body('v', nested) instanceof Error)
  const shallow = wrap_variant(Uint8Array.from([1, 0x79, 0, 7]))
  const decoded = decode_body('v', shallow)
  assert.ok(!(decoded instanceof Error), decoded?.message)
  assert.equal(decoded[0].value.value, 7)
})

await test('replace_sender adds a sender without re-encoding the raw body', () => {
  const unknown = string_entry(42, 's', 'opaque')
  const body = string_body('payload')
  const original = raw_message({
    serial: 77,
    flags: 4,
    entries: [...valid_call_entries(), signature_entry(8, 's'), unknown],
    body,
  })
  const rewritten = replace_sender(original, ':1.42')
  assert.ok(!(rewritten instanceof Error), rewritten?.message)
  const message = parse_message(rewritten)
  assert.ok(!(message instanceof Error), message?.message)
  assert.equal(message.fields.sender, ':1.42')
  assert.equal(message.fields.path, '/a')
  assert.equal(message.fields.member, 'Hi')
  assert.equal(message.serial, 77)
  assert.equal(message.flags, 4)
  assert.deepEqual(message.body, ['payload'])
  assert.deepEqual(message.rawBody, body)
  assert.ok(contains(rewritten, unknown.slice()))
})

await test('replace_sender replaces an existing sender and keeps endianness', () => {
  for (const littleEndian of [true, false]) {
    const body = string_body('body-bytes', littleEndian)
    const original = raw_message({
      littleEndian,
      serial: 12,
      entries: [
        ...valid_call_entries(littleEndian),
        string_entry(7, 's', ':1.9', littleEndian),
        signature_entry(8, 's', littleEndian),
      ],
      body,
    })
    const parsed_original = parse_message(original)
    assert.ok(!(parsed_original instanceof Error), parsed_original?.message)
    assert.equal(parsed_original.fields.sender, ':1.9')
    const rewritten = replace_sender(original, ':1.42')
    assert.ok(!(rewritten instanceof Error), rewritten?.message)
    assert.equal(rewritten[0], original[0])
    const message = parse_message(rewritten)
    assert.ok(!(message instanceof Error), message?.message)
    assert.equal(message.littleEndian, littleEndian)
    assert.equal(message.fields.sender, ':1.42')
    assert.equal(message.serial, 12)
    assert.deepEqual(message.rawBody, body)
    const parsed_again = parse_message(rewritten)
    assert.equal(parsed_again.fields.sender, ':1.42')
  }
})

await test('replace_sender rejects malformed input and invalid sender names', () => {
  const valid = raw_message({ entries: valid_call_entries() })
  assert.ok(replace_sender(valid, 'not a name') instanceof Error)
  assert.ok(replace_sender(valid, ':1') instanceof Error)
  assert.ok(replace_sender(valid.subarray(0, 10), ':1.2') instanceof Error)
})
