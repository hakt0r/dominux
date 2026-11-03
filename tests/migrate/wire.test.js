// wire — framing, versioning, checksums and byte strings.

import { test, assert } from 'test:runner'
import { decode_snapshot, encode_snapshot, HEADER_BYTES, WIRE_VERSION } from '../../src/server/migrate/wire.js'

const sample = () => ({
  format: 'dominux-seat',
  version: 1,
  screen: { width: 8, height: 4 },
  pixels: new Uint8Array([0, 1, 2, 253, 254, 255]),
  nested: { names: ['a', 'b'], depth: 3 },
})

const tamper = (bytes, index, value) => {
  const copy = new Uint8Array(bytes)
  copy[index] = value
  return copy
}

await test('a snapshot round-trips through the frame with byte strings intact', () => {
  const bytes = encode_snapshot(sample())
  assert.ok(bytes instanceof Uint8Array, 'encode returns bytes')
  assert.ok(bytes.length > HEADER_BYTES, 'the payload follows the header')
  const decoded = decode_snapshot(bytes)
  assert.equal(decoded.ok, true, decoded.error?.message)
  assert.deepEqual([...decoded.snapshot.pixels], [0, 1, 2, 253, 254, 255], 'typed arrays decode')
  assert.deepEqual(decoded.snapshot.nested, sample().nested, 'plain data survives')
})

await test('a corrupted payload is rejected by the checksum', () => {
  const bytes = encode_snapshot(sample())
  const corrupted = tamper(bytes, bytes.length - 1, bytes[bytes.length - 1] ^ 0xff)
  const decoded = decode_snapshot(corrupted)
  assert.equal(decoded.ok, false)
  assert.match(decoded.error.message, /checksum/)
})

await test('a truncated frame is rejected by the length field', () => {
  const bytes = encode_snapshot(sample())
  const decoded = decode_snapshot(bytes.subarray(0, bytes.length - 1))
  assert.equal(decoded.ok, false)
  assert.match(decoded.error.message, /length/)
})

await test('a bad magic is rejected before parsing', () => {
  const bytes = tamper(encode_snapshot(sample()), 0, 0x00)
  const decoded = decode_snapshot(bytes)
  assert.equal(decoded.ok, false)
  assert.match(decoded.error.message, /magic/)
})

await test('an unknown wire version is rejected', () => {
  const bytes = encode_snapshot(sample())
  const copy = new Uint8Array(bytes)
  new DataView(copy.buffer).setUint16(4, WIRE_VERSION + 1, true)
  const decoded = decode_snapshot(copy)
  assert.equal(decoded.ok, false)
  assert.match(decoded.error.message, /version/)
})

await test('a non-serializable snapshot returns an Error rather than throwing', () => {
  const result = encode_snapshot({ format: 'dominux-seat', version: 1, bad: 1n })
  assert.ok(result instanceof Error)
  assert.match(result.message, /not serializable/)
})

await test('decode returns an Error value for a non-frame input', () => {
  const decoded = decode_snapshot('not bytes')
  assert.equal(decoded.ok, false)
  assert.match(decoded.error.message, /Uint8Array/)
})
