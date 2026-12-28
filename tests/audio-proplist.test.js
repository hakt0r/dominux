// audio proplist — tagged key/value pairs, bounds, map helpers and malformed cases.

import { assert, test } from 'test:runner'
import { MAX_PROPERTY_BYTES } from '../src/audio/pulse/constants.js'
import {
  create_proplist,
  decode_proplist,
  encode_proplist,
  plist_get,
  plist_get_string,
  plist_set,
} from '../src/audio/pulse/proplist.js'

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
const BYTES = (values) => Uint8Array.from(values)

test('encode_proplist emits the golden PulseAudio layout', () => {
  const raw = encode_proplist(new Map([['a', BYTES([0x62])]]))
  assert.equal(TO_HEX(raw), '50 74 61 00 4c 00 00 00 01 78 00 00 00 01 62 4e')
  const empty = encode_proplist(new Map())
  assert.equal(TO_HEX(empty), '50 4e')
  const string_value = encode_proplist(new Map([['application.name', 'paplay']]))
  assert.equal(
    TO_HEX(string_value),
    '50 74 61 70 70 6c 69 63 61 74 69 6f 6e 2e 6e 61 6d 65 00 ' +
      '4c 00 00 00 07 78 00 00 00 07 70 61 70 6c 61 79 00 4e',
  )
})

test('decode_proplist round-trips keys, byte values and terms', () => {
  const source = new Map([
    ['media.title', BYTES([0x48, 0x69])],
    ['application.name', BYTES([0x70, 0x61, 0x00])],
  ])
  const bytes = encode_proplist(source)
  const decoded = decode_proplist(bytes)
  assert.ok(decoded.ok)
  assert.equal(decoded.next, bytes.length)
  assert.equal(decoded.value.size, 2)
  assert.deepEqual(decoded.value.get('media.title'), BYTES([0x48, 0x69]))
  assert.deepEqual(decoded.value.get('application.name'), BYTES([0x70, 0x61, 0x00]))
})

test('create_proplist, plist_set and plist_get normalise string properties', () => {
  const from_pairs = create_proplist([['application.name', 'paplay']])
  assert.ok(from_pairs instanceof Map)
  assert.deepEqual(plist_get(from_pairs, 'application.name'), BYTES([0x70, 0x61, 0x70, 0x6c, 0x61, 0x79, 0x00]))
  assert.equal(plist_get_string(from_pairs, 'application.name'), 'paplay')
  assert.equal(plist_get_string(from_pairs, 'missing'), null)
  assert.equal(plist_get(from_pairs, 'missing'), null)
  assert.equal(plist_set(from_pairs, 'k', 'v'), null)
  assert.equal(plist_get_string(from_pairs, 'k'), 'v')
  assert.ok(plist_set(from_pairs, 'k', [1, 2]) instanceof Error)
  assert.ok(plist_set(from_pairs, '', 'v') instanceof Error)
  assert.ok(plist_set(from_pairs, 'bad\u007f', 'v') instanceof Error)
  assert.ok(plist_set(from_pairs, 'k', 'bad\0text') instanceof Error)
  assert.ok(plist_set(from_pairs, 'k', 'bad \ud800') instanceof Error)
  assert.ok(plist_set(new Map(), 'k', new Uint8Array(MAX_PROPERTY_BYTES + 1)) instanceof Error)
  assert.ok(plist_set(null, 'k', 'v') instanceof Error)
  assert.ok(plist_set(new Map(), 'k', new Uint8Array(MAX_PROPERTY_BYTES)) === null)
  assert.ok(create_proplist('nope') instanceof Error)
  assert.ok(create_proplist([['k']]) instanceof Error)
  assert.deepEqual(plist_get(from_pairs, 'bad\u007f'), null)
})

test('plist_get_string accepts raw bytes and rejects invalid UTF-8', () => {
  const map = new Map([
    ['plain', BYTES([0x68, 0x69])],
    ['nul', BYTES([0x68, 0x69, 0x00])],
    ['bad', BYTES([0xc3, 0x28])],
    ['binary', BYTES([0x00, 0x01])],
  ])
  assert.equal(plist_get_string(map, 'plain'), 'hi')
  assert.equal(plist_get_string(map, 'nul'), 'hi')
  assert.equal(plist_get_string(map, 'bad'), null)
  assert.equal(plist_get_string(map, 'binary'), null)
})

test('truncated proplist prefixes report partial reads', () => {
  const bytes = encode_proplist(new Map([['a', BYTES([0x62])]]))
  for (let length = 0; length < bytes.length; length += 1) {
    const result = decode_proplist(bytes.slice(0, length))
    assert.equal(result.ok, false)
    assert.equal(result.partial, true, `cut at ${length}: ${result.error?.message}`)
  }
})

test('malformed proplists return errors', () => {
  assert.ok(decode_proplist(BYTES([0x50, 0x74, 0x01, 0x00, 0x4e])).error instanceof Error)
  assert.ok(
    decode_proplist(BYTES([
      0x50,
      0x74,
      0x61,
      0x00,
      0x4c,
      0,
      0,
      0,
      2,
      0x78,
      0,
      0,
      0,
      1,
      0x62,
      0x4e,
    ])).error instanceof Error,
  )
  assert.ok(
    decode_proplist(BYTES([
      0x50,
      0x74,
      0x61,
      0x00,
      0x4c,
      0x00,
      0x01,
      0x00,
      0x01,
      0x78,
      0x00,
      0x01,
      0x00,
      0x01,
      ...new Array(MAX_PROPERTY_BYTES + 1).fill(0x62),
      0x4e,
    ])).error instanceof Error,
  )
  assert.ok(decode_proplist(BYTES([0x50])).partial === true)
  assert.ok(decode_proplist('nope').error instanceof Error)
  assert.ok(encode_proplist('nope') instanceof Error)
})

test('proplist decoding respects a starting offset', () => {
  const bytes = encode_proplist(new Map([['k', BYTES([1])]]))
  const prefixed = new Uint8Array(bytes.length + 2)
  prefixed.set(bytes, 2)
  const decoded = decode_proplist(prefixed, 2)
  assert.ok(decoded.ok)
  assert.equal(decoded.next, prefixed.length)
  assert.deepEqual(decoded.value.get('k'), BYTES([1]))
})
