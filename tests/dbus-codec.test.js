import { assert, test } from 'test:runner'
import { decode_body, decode_value, encode_body, encode_value, valid_signature } from '../src/dbus/codec.js'

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')

const round_trip = (signature, body, littleEndian = true) => {
  const bytes = encode_body(signature, body, littleEndian)
  const decoded = decode_body(signature, bytes, littleEndian)
  assert.ok(!(decoded instanceof Error), decoded?.message)
  return decoded
}

await test('valid_signature accepts every mapped type and nesting', () => {
  for (
    const signature of [
      '',
      'y',
      'n',
      'q',
      'i',
      'u',
      'x',
      't',
      'd',
      'b',
      's',
      'o',
      'g',
      'h',
      'v',
      'ay',
      'as',
      'a{sv}',
      '(ii)',
      'a(i)',
      '(a{sv}i)',
      'aay',
      'a{sa{sv}}',
    ]
  ) {
    assert.ok(valid_signature(signature), signature)
  }
})

await test('valid_signature rejects malformed signatures', () => {
  for (const signature of ['a', '{sv}', '(i', 'i)', 'a{vs}', 'a{si', 'z', 'a{}', '()', 'a{ii})']) {
    assert.ok(!valid_signature(signature), signature)
  }
})

await test('integer, boolean and floating-point values round-trip', () => {
  const body = [200, -1234, 60000, -123456, 4000000000, -9007199254740991, 9007199254740991, 2.5, true]
  assert.deepEqual(round_trip('ynqiuxtdb', body), body)
})

await test('64-bit values beyond MAX_SAFE_INTEGER round-trip as bigint', () => {
  const body = [9007199254740993n, 18446744073709551615n, -(2n ** 63n)]
  const decoded = round_trip('xtx', body)
  assert.deepEqual(decoded, body)
})

await test('64-bit values inside the safe range decode as numbers', () => {
  assert.deepEqual(round_trip('xt', [42, 99]), [42, 99])
})

await test('strings, object paths and signatures round-trip', () => {
  const body = ['hello', '', '/org/example/Thing', 'a{sv}']
  assert.deepEqual(round_trip('ssog', body), body)
})

await test('long strings survive intact', () => {
  const long = 'x'.repeat(10000)
  assert.deepEqual(round_trip('s', [long]), [long])
})

await test('ay decodes to a Uint8Array and accepts a plain array on encode', () => {
  const decoded = round_trip('ay', [Uint8Array.from([0, 1, 255])])
  assert.deepEqual(decoded[0], Uint8Array.from([0, 1, 255]))
  const from_array = round_trip('ay', [[1, 2, 3]])
  assert.deepEqual(from_array[0], Uint8Array.from([1, 2, 3]))
})

await test('arrays of strings keep order and decode as arrays', () => {
  const body = [['one', '', 'two']]
  assert.deepEqual(round_trip('as', body), body)
})

await test('a{sv} decodes to a Map, including nested variants and dicts', () => {
  const nested = new Map([['deep', { signature: 's', value: 'value' }]])
  const body = [
    new Map([
      ['name', { signature: 's', value: 'thing' }],
      ['count', { signature: 'u', value: 3 }],
      ['nested', { signature: 'a{sv}', value: nested }],
    ]),
  ]
  assert.deepEqual(round_trip('a{sv}', body), body)
})

await test('structs decode as arrays and arrays of structs keep their shape', () => {
  assert.deepEqual(round_trip('(is)', [[7, 'x']]), [[7, 'x']])
  assert.deepEqual(round_trip('a(ii)', [[[1, 2], [3, 4]]]), [[[1, 2], [3, 4]]])
})

await test('variants of variants round-trip', () => {
  const body = [{ signature: 'v', value: { signature: 's', value: 'deep' } }]
  assert.deepEqual(round_trip('v', body), body)
})

await test('empty arrays and empty dicts round-trip', () => {
  assert.deepEqual(round_trip('as', [[]]), [[]])
  assert.deepEqual(round_trip('ay', [new Uint8Array(0)]), [new Uint8Array(0)])
  const dict = round_trip('a{sv}', [new Map()])
  assert.ok(dict[0] instanceof Map)
  assert.equal(dict[0].size, 0)
})

await test('big-endian bodies round-trip and differ on the wire', () => {
  const body = [7, -2, 300, 3.5, true, 'be', new Map([['k', { signature: 'y', value: 1 }]])]
  const signature = 'ynqdbsa{sv}'
  assert.deepEqual(round_trip(signature, body, false), body)
  const little = encode_body(signature, body, true)
  const big = encode_body(signature, body, false)
  assert.notDeepEqual(little, big)
})

await test('big-endian scalar bytes decode with the flag cleared', () => {
  const bytes = Uint8Array.from([0, 0, 0, 42, 0, 5])
  assert.deepEqual(decode_body('un', bytes, false), [42, 5])
})

await test('encoding is byte-exact for a string and a dict entry', () => {
  assert.equal(TO_HEX(encode_body('s', ['a'])), '01 00 00 00 61 00')
  const entry = new Map([['k', { signature: 'y', value: 7 }]])
  assert.equal(TO_HEX(encode_body('a{sv}', [entry])), '0a 00 00 00 00 00 00 00 01 00 00 00 6b 00 01 79 00 07')
})

await test('decode_value reads one value and reports an Error on truncation', () => {
  assert.equal(decode_value('y', Uint8Array.from([9])), 9)
  assert.ok(decode_value('s', Uint8Array.from([5, 0, 0, 0, 65])) instanceof Error)
})

await test('truncated bodies are Error values, not exceptions', () => {
  assert.ok(decode_body('s', Uint8Array.from([5, 0, 0, 0, 65])) instanceof Error)
  assert.ok(decode_body('ay', Uint8Array.from([4, 0, 0, 0, 1, 2])) instanceof Error)
  assert.ok(decode_body('u', Uint8Array.from([1, 2])) instanceof Error)
  assert.ok(decode_body('a(ii)', Uint8Array.from([8, 0, 0, 0, 0, 0, 0, 0])) instanceof Error)
})
