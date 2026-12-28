import { assert, test } from 'test:runner'
import {
  create_accumulator,
  decode_frame,
  decode_header,
  decode_metadata,
  encode_frame,
  encode_header,
  ENCODING_DEFLATE_RAW,
  ENCODING_RAW,
  HEADER_BYTES,
  MAGIC,
  MAGIC_TEXT,
  MAX_METADATA_BYTES,
  MAX_PAYLOAD_BYTES,
  VERSION,
} from '../src/mesh/wire.js'

const bytes = (...values) => Uint8Array.from(values)
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

await test('constants match the DMSH header layout', () => {
  assert.equal(MAGIC_TEXT, 'DMSH')
  assert.deepEqual([...MAGIC], [0x44, 0x4d, 0x53, 0x48])
  assert.equal(VERSION, 1)
  assert.equal(HEADER_BYTES, 24)
  assert.equal(MAX_METADATA_BYTES, 1024 * 1024)
  assert.equal(MAX_PAYLOAD_BYTES, 16 * 1024 * 1024)
})

await test('encode_header writes the exact little-endian header bytes', () => {
  const encoded = encode_header({
    type: 0x2a,
    flags: 0x05,
    sequence: 0x11223344,
    metadataLength: 2,
    payloadLength: 3,
    encoding: ENCODING_DEFLATE_RAW,
  })
  assert.ok(encoded.ok)
  assert.deepEqual([...encoded.bytes], [
    0x44,
    0x4d,
    0x53,
    0x48,
    0x01,
    0x00,
    0x2a,
    0x05,
    0x44,
    0x33,
    0x22,
    0x11,
    0x02,
    0x00,
    0x00,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    0x00,
    0x00,
  ])
  const decoded = decode_header(encoded.bytes)
  assert.ok(decoded.ok)
  assert.equal(decoded.header.type, 0x2a)
  assert.equal(decoded.header.flags, 0x05)
  assert.equal(decoded.header.sequence, 0x11223344)
  assert.equal(decoded.header.metadataLength, 2)
  assert.equal(decoded.header.payloadLength, 3)
  assert.equal(decoded.header.encoding, ENCODING_DEFLATE_RAW)
})

await test('bad magic, version, encoding and field ranges are rejected', () => {
  const good = encode_header({ type: 1, metadataLength: 2, payloadLength: 0 }).bytes
  const bad_magic = good.slice()
  bad_magic[0] = 0x00
  assert.equal(decode_header(bad_magic).ok, false)
  assert.ok(decode_header(bad_magic).errors[0].includes('bad magic'))
  const bad_version = good.slice()
  bad_version[4] = 2
  assert.equal(decode_header(bad_version).ok, false)
  assert.ok(decode_header(bad_version).errors[0].includes('version'))
  const bad_encoding = encode_header({ type: 1, metadataLength: 2, payloadLength: 0, encoding: 9 })
  assert.equal(bad_encoding.ok, false)
  assert.equal(encode_header({ type: 256, metadataLength: 2, payloadLength: 0 }).ok, false)
  assert.equal(encode_header({ type: 1, flags: -1, metadataLength: 2, payloadLength: 0 }).ok, false)
  assert.equal(encode_header({ type: 1, sequence: -1, metadataLength: 2, payloadLength: 0 }).ok, false)
  assert.equal(encode_header({ type: 1, metadataLength: MAX_METADATA_BYTES + 1, payloadLength: 0 }).ok, false)
  assert.equal(encode_header({ type: 1, metadataLength: 0, payloadLength: MAX_PAYLOAD_BYTES + 1 }).ok, false)
  assert.equal(encode_header({ type: 1, metadataLength: 0, payloadLength: 0, magic: 'NOPE' }).ok, false)
  assert.equal(decode_header(new Uint8Array(10)).ok, false)
})

await test('decode_header rejects an oversize header declared by bytes', () => {
  const header = encode_header({ type: 1, metadataLength: 1, payloadLength: 0 }).bytes.slice()
  const view = new DataView(header.buffer)
  view.setUint32(12, MAX_METADATA_BYTES + 1, true)
  const decoded_meta = decode_header(header)
  assert.equal(decoded_meta.ok, false)
  assert.ok(decoded_meta.errors[0].includes('metadata length exceeds'))
  view.setUint32(12, 1, true)
  view.setUint32(16, MAX_PAYLOAD_BYTES + 1, true)
  const decoded_payload = decode_header(header)
  assert.equal(decoded_payload.ok, false)
  assert.ok(decoded_payload.errors[0].includes('payload length exceeds'))
})

await test('encode_frame and decode_frame round-trip metadata and payload', () => {
  const metadata = { window: 'host/1/0x1', serial: 7 }
  const payload = bytes(1, 2, 3, 4)
  const encoded = encode_frame({
    type: 6,
    flags: 2,
    sequence: 99,
    metadata,
    payload,
    encoding: ENCODING_RAW,
  })
  assert.ok(encoded.ok)
  assert.equal(encoded.bytes.length, HEADER_BYTES + encoded.metadataBytes.length + 4)
  const decoded = decode_frame(encoded.bytes)
  assert.ok(decoded.ok)
  assert.equal(decoded.consumed, encoded.bytes.length)
  assert.equal(decoded.frame.type, 6)
  assert.equal(decoded.frame.flags, 2)
  assert.equal(decoded.frame.sequence, 99)
  assert.equal(decoded.frame.encoding, ENCODING_RAW)
  assert.deepEqual(decoded.frame.metadata, metadata)
  assert.deepEqual([...decoded.frame.payload], [1, 2, 3, 4])
})

await test('encode_frame accepts string and byte metadata and rejects invalid metadata', () => {
  const from_string = encode_frame({ type: 1, metadata: '{"a":1}' })
  assert.ok(from_string.ok)
  assert.deepEqual(decode_frame(from_string.bytes).frame.metadata, { a: 1 })
  const from_bytes = encode_frame({ type: 1, metadata: new TextEncoder().encode('{"b":2}') })
  assert.ok(from_bytes.ok)
  assert.deepEqual(decode_frame(from_bytes.bytes).frame.metadata, { b: 2 })
  assert.equal(encode_frame({ type: 1, metadata: '{bad' }).ok, false)
  assert.equal(encode_frame({ type: 1, metadata: '[1,2]' }).ok, false)
  assert.equal(encode_frame({ type: 1, metadata: 'null' }).ok, false)
  assert.equal(encode_frame({ type: 1, metadata: 'x'.repeat(MAX_METADATA_BYTES + 1) }).ok, false)
  assert.equal(encode_frame({ type: 1, metadata: {}, payload: 'not-bytes' }).ok, false)
  const circular = {}
  circular.self = circular
  assert.equal(encode_frame({ type: 1, metadata: circular }).ok, false)
  assert.equal(decode_metadata(new TextEncoder().encode('42')).ok, false)
})

await test('decode_frame rejects truncated and malformed frames', () => {
  const encoded = encode_frame({ type: 1, metadata: { a: 1 }, payload: bytes(9, 8) })
  assert.equal(decode_frame(encoded.bytes.slice(0, 23)).ok, false)
  assert.equal(decode_frame(encoded.bytes.slice(0, HEADER_BYTES + 1)).ok, false)
  assert.equal(decode_frame(encoded.bytes.slice(0, encoded.bytes.length - 1)).ok, false)
  const broken = encoded.bytes.slice()
  broken[HEADER_BYTES] = 0x7b
  broken[HEADER_BYTES + 1] = 0x7b
  assert.equal(decode_frame(broken).ok, false)
})

await test('decode_frame consumes one frame and leaves following bytes', () => {
  const first = encode_frame({ type: 1, metadata: { n: 1 } })
  const second = encode_frame({ type: 2, metadata: { n: 2 } })
  const both = concat(first.bytes, second.bytes)
  const decoded = decode_frame(both)
  assert.ok(decoded.ok)
  assert.equal(decoded.consumed, first.bytes.length)
  assert.deepEqual(decoded.frame.metadata, { n: 1 })
  const next = decode_frame(both, decoded.consumed)
  assert.ok(next.ok)
  assert.deepEqual(next.frame.metadata, { n: 2 })
})

await test('streaming accumulator reassembles fragmented frames', () => {
  const frames = [
    encode_frame({ type: 1, sequence: 1, metadata: { a: 1 }, payload: bytes(1, 2, 3) }).bytes,
    encode_frame({ type: 2, sequence: 2, metadata: { b: 'hello world' }, payload: bytes(4, 5) }).bytes,
    encode_frame({ type: 3, sequence: 3, metadata: { c: true } }).bytes,
  ]
  const stream = concat(...frames)
  const accumulator = create_accumulator()
  const out = []
  for (let offset = 0; offset < stream.length; offset += 5) {
    const pushed = accumulator.push(stream.slice(offset, offset + 5))
    assert.ok(pushed.ok)
    out.push(...pushed.frames)
  }
  assert.equal(out.length, 3)
  assert.deepEqual(out.map((frame) => frame.sequence), [1, 2, 3])
  assert.deepEqual(out.map((frame) => frame.metadata), [{ a: 1 }, { b: 'hello world' }, { c: true }])
  assert.deepEqual([...out[0].payload], [1, 2, 3])
  assert.equal(accumulator.pending(), 0)
})

await test('streaming accumulator returns coalesced frames in one push', () => {
  const one = encode_frame({ type: 1, metadata: { n: 1 } }).bytes
  const two = encode_frame({ type: 2, metadata: { n: 2 } }).bytes
  const accumulator = create_accumulator()
  const pushed = accumulator.push(concat(one, two))
  assert.ok(pushed.ok)
  assert.equal(pushed.frames.length, 2)
  assert.equal(pushed.pending, 0)
  const partial = accumulator.push(one.slice(0, 10))
  assert.ok(partial.ok)
  assert.equal(partial.frames.length, 0)
  assert.equal(accumulator.pending(), 10)
  assert.equal(accumulator.push(one.slice(10)).frames.length, 1)
  assert.equal(accumulator.pending(), 0)
})

await test('streaming accumulator rejects bad magic and oversize headers', () => {
  const bad = encode_frame({ type: 1, metadata: {} }).bytes.slice()
  bad[1] = 0x00
  const accumulator = create_accumulator()
  const rejected = accumulator.push(concat(bad, encode_frame({ type: 1, metadata: {} }).bytes))
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('bad magic'))
  assert.equal(accumulator.pending(), 0)
  const header = encode_header({ type: 1, metadataLength: 1, payloadLength: 0 }).bytes.slice()
  new DataView(header.buffer).setUint32(16, MAX_PAYLOAD_BYTES + 1, true)
  const oversize = accumulator.push(header)
  assert.equal(oversize.ok, false)
  assert.ok(oversize.errors[0].includes('payload length exceeds'))
  assert.equal(accumulator.pending(), 0)
  assert.equal(accumulator.push('nope').ok, false)
})
