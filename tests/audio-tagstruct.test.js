// audio tagstruct — golden PulseAudio tag bytes, roundtrips, partials, malformed cases.

import { assert, test } from 'test:runner'
import {
  ENCODING_PCM,
  MAX_PROPERTY_BYTES,
  MAX_STRING_BYTES,
  SAMPLE_FLOAT32LE,
  SAMPLE_S16LE,
} from '../src/audio/pulse/constants.js'
import {
  create_reader,
  create_writer,
  decode_value,
  valid_proplist_key,
  valid_utf8_text,
} from '../src/audio/pulse/tagstruct.js'

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')

const encoded = (write) => {
  const writer = create_writer()
  write(writer)
  const bytes = writer.bytes()
  assert.ok(!(bytes instanceof Error), bytes?.message)
  return bytes
}

const sample_spec = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
const stereo_map = { channels: 2, positions: [1, 2] }
const stereo_volume = { channels: 2, values: [0x10000, 0x8000] }

test('writers emit exact big-endian tagged scalar bytes', () => {
  assert.equal(TO_HEX(encoded((writer) => writer.u8(0x2a))), '42 2a')
  assert.equal(TO_HEX(encoded((writer) => writer.u32(0x01020304))), '4c 01 02 03 04')
  assert.equal(
    TO_HEX(encoded((writer) => writer.u64(0x0102030405060708n))),
    '52 01 02 03 04 05 06 07 08',
  )
  assert.equal(TO_HEX(encoded((writer) => writer.s64(-1))), '72 ff ff ff ff ff ff ff ff')
  assert.equal(TO_HEX(encoded((writer) => writer.usec(1000000))), '55 00 00 00 00 00 0f 42 40')
  assert.equal(TO_HEX(encoded((writer) => writer.boolean(true))), '31')
  assert.equal(TO_HEX(encoded((writer) => writer.boolean(false))), '30')
  assert.equal(TO_HEX(encoded((writer) => writer.string('hi'))), '74 68 69 00')
  assert.equal(TO_HEX(encoded((writer) => writer.string(''))), '74 00')
  assert.equal(TO_HEX(encoded((writer) => writer.string_null())), '4e')
  assert.equal(TO_HEX(encoded((writer) => writer.arbitrary(Uint8Array.from([0xde, 0xad])))), '78 00 00 00 02 de ad')
  assert.equal(TO_HEX(encoded((writer) => writer.volume(0x10000))), '56 00 01 00 00')
  assert.equal(
    TO_HEX(encoded((writer) => writer.timeval({ sec: 5, usec: 6 }))),
    '54 00 00 00 05 00 00 00 06',
  )
})

test('sample spec, channel map, cvolume and format info have exact layouts', () => {
  assert.equal(TO_HEX(encoded((writer) => writer.sample_spec(sample_spec))), '61 03 02 00 00 bb 80')
  assert.equal(
    TO_HEX(encoded((writer) =>
      writer.sample_spec({
        format: SAMPLE_FLOAT32LE,
        channels: 1,
        rate: 44100,
      })
    )),
    '61 05 01 00 00 ac 44',
  )
  assert.equal(TO_HEX(encoded((writer) => writer.channel_map(stereo_map))), '6d 02 01 02')
  assert.equal(
    TO_HEX(encoded((writer) => writer.cvolume(stereo_volume))),
    '76 02 00 01 00 00 00 00 80 00',
  )
  assert.equal(
    TO_HEX(encoded((writer) => writer.format_info({ encoding: ENCODING_PCM, proplist: new Map() }))),
    '66 42 01 50 4e',
  )
})

test('proplists write tagged NUL-terminated keys and length-prefixed values', () => {
  const raw = encoded((writer) => writer.proplist(new Map([['a', Uint8Array.from([0x62])]])))
  assert.equal(TO_HEX(raw), '50 74 61 00 4c 00 00 00 01 78 00 00 00 01 62 4e')
  const text = encoded((writer) => writer.proplist(new Map([['application.name', 'paplay']])))
  assert.equal(
    TO_HEX(text),
    '50 74 61 70 70 6c 69 63 61 74 69 6f 6e 2e 6e 61 6d 65 00 ' +
      '4c 00 00 00 07 78 00 00 00 07 70 61 70 6c 61 79 00 4e',
  )
  assert.equal(TO_HEX(encoded((writer) => writer.proplist(new Map()))), '50 4e')
})

test('typed readers decode what the writers produced', () => {
  const reader = create_reader(encoded((writer) => {
    writer.u8(255)
    writer.u32(0xffffffff)
    writer.u64(18446744073709551615n)
    writer.s64(-9007199254740993n)
    writer.usec(42)
    writer.boolean(true)
    writer.boolean(false)
    writer.string('caf\u00e9')
    writer.string_null()
    writer.arbitrary(Uint8Array.from([1, 2, 3]))
    writer.sample_spec(sample_spec)
    writer.channel_map(stereo_map)
    writer.cvolume(stereo_volume)
    writer.volume(0x8000)
    writer.timeval({ sec: 7, usec: 9 })
  }))
  assert.equal(reader.read_u8().value, 255)
  assert.equal(reader.read_u32().value, 0xffffffff)
  assert.equal(reader.read_u64().value, 18446744073709551615n)
  assert.equal(reader.read_s64().value, -9007199254740993n)
  assert.equal(reader.read_usec().value, 42)
  assert.equal(reader.read_boolean().value, true)
  assert.equal(reader.read_boolean().value, false)
  assert.equal(reader.read_string().value, 'caf\u00e9')
  assert.equal(reader.read_string().value, null)
  assert.deepEqual(reader.read_arbitrary().value, Uint8Array.from([1, 2, 3]))
  assert.deepEqual(reader.read_sample_spec().value, sample_spec)
  assert.deepEqual(reader.read_channel_map().value, stereo_map)
  assert.deepEqual(reader.read_cvolume().value, stereo_volume)
  assert.equal(reader.read_volume().value, 0x8000)
  assert.deepEqual(reader.read_timeval().value, { sec: 7, usec: 9 })
  assert.ok(reader.eof())
})

test('safe-range 64-bit values decode as numbers', () => {
  const bytes = encoded((writer) => {
    writer.u64(42)
    writer.s64(-7)
  })
  const reader = create_reader(bytes)
  assert.equal(reader.read_u64().value, 42)
  assert.equal(reader.read_s64().value, -7)
})

test('generic decode_value reads proplists', () => {
  const bytes = encoded((writer) => writer.proplist(new Map([['k', Uint8Array.from([9])]])))
  const result = decode_value(bytes)
  assert.ok(result.ok)
  assert.ok(result.value instanceof Map)
  assert.deepEqual(result.value.get('k'), Uint8Array.from([9]))
})

test('every truncated prefix reports partial instead of an error', () => {
  const values = [
    encoded((writer) => writer.u8(1)),
    encoded((writer) => writer.u32(7)),
    encoded((writer) => writer.u64(8)),
    encoded((writer) => writer.s64(-8)),
    encoded((writer) => writer.boolean(true)),
    encoded((writer) => writer.string('hello')),
    encoded((writer) => writer.arbitrary(Uint8Array.from([1, 2, 3]))),
    encoded((writer) => writer.sample_spec(sample_spec)),
    encoded((writer) => writer.channel_map(stereo_map)),
    encoded((writer) => writer.cvolume(stereo_volume)),
    encoded((writer) => writer.proplist(new Map([['a', Uint8Array.from([1])]]))),
    encoded((writer) => writer.format_info({ encoding: ENCODING_PCM, proplist: new Map() })),
  ]
  for (const bytes of values) {
    for (let length = 0; length < bytes.length; length += 1) {
      const result = decode_value(bytes.slice(0, length))
      assert.equal(result.ok, false, `${TO_HEX(bytes)} cut at ${length}`)
      assert.equal(result.partial, true, `${TO_HEX(bytes)} cut at ${length}: ${result.error?.message}`)
    }
  }
})

test('malformed values are errors, not throws', () => {
  assert.ok(decode_value(Uint8Array.from([0x00])).error instanceof Error)
  assert.ok(decode_value(Uint8Array.from([0x4d, 0x01, 0x02, 0x03, 0x04])).error instanceof Error)
  assert.equal(decode_value(Uint8Array.from([0x4c, 0x01, 0x02])).partial, true)
  assert.ok(decode_value(Uint8Array.from([0x74, 0xc3, 0x28, 0x00])).error instanceof Error)
  assert.ok(decode_value(Uint8Array.from([0x74, ...new Array(MAX_STRING_BYTES + 1).fill(0x61)])).error instanceof Error)
  assert.ok(decode_value(Uint8Array.from([0x78, 0, 0, 0, 3, 1, 2])).partial === true)
  assert.ok(decode_value(Uint8Array.from([0x78, 0, 0, 0, 3, 1, 2, 3])).ok)
  assert.ok(decode_value(new Uint8Array(0), 2).error instanceof Error)
  assert.ok(decode_value('nope').error instanceof Error)
  const wrong = create_reader(Uint8Array.from([0x4c, 0, 0, 0, 1]))
  assert.ok(wrong.read_string().error instanceof Error)
})

test('reader offset handling and eof are explicit', () => {
  const bytes = encoded((writer) => {
    writer.u8(1)
    writer.u8(2)
  })
  const reader = create_reader(bytes, 2)
  assert.equal(reader.read_u8().value, 2)
  assert.ok(reader.eof())
  assert.ok(create_reader(bytes, 99).read_u8().error instanceof Error)
  assert.equal(create_reader(bytes).remaining(), 4)
})

test('proplist value length mismatch and oversized keys fail', () => {
  const bad_length = Uint8Array.from([0x50, 0x74, 0x61, 0x00, 0x4c, 0, 0, 0, 2, 0x78, 0, 0, 0, 1, 0x62, 0x4e])
  assert.ok(decode_value(bad_length).error instanceof Error)
  const too_long = Uint8Array.from([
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
  ])
  assert.ok(decode_value(too_long).error instanceof Error)
  assert.ok(!valid_proplist_key(''))
  assert.ok(!valid_proplist_key('bad key\u007f'))
  assert.ok(valid_proplist_key('application.name'))
})

test('UTF-8 validation rejects lone surrogates and accepts astral text', () => {
  assert.ok(valid_utf8_text('hello \u{1f3b5}'))
  assert.ok(!valid_utf8_text('bad \ud800'))
  assert.ok(!valid_utf8_text('bad \udc00'))
  const bytes = encoded((writer) => writer.string('\u{1f3b5}'))
  assert.equal(TO_HEX(bytes), '74 f0 9f 8e b5 00')
})

test('writer validation errors come back as Error values', () => {
  const cases = [
    (writer) => writer.u8(256),
    (writer) => writer.u32(-1),
    (writer) => writer.u64(-1),
    (writer) => writer.u64(2n ** 64n),
    (writer) => writer.s64(2n ** 63n),
    (writer) => writer.usec(1.5),
    (writer) => writer.boolean('yes'),
    (writer) => writer.string('bad\0text'),
    (writer) => writer.string('bad \ud800'),
    (writer) => writer.string('a'.repeat(MAX_STRING_BYTES + 1)),
    (writer) => writer.arbitrary([1, 2]),
    (writer) => writer.sample_spec({ format: 99, channels: 2, rate: 48000 }),
    (writer) => writer.channel_map({ channels: 2, positions: [1] }),
    (writer) => writer.cvolume({ channels: 1, values: [0xffffffff] }),
    (writer) => writer.volume(0xffffffff),
    (writer) => writer.timeval({ sec: -1, usec: 0 }),
    (writer) => writer.proplist('not a map'),
    (writer) => writer.proplist(new Map([['bad\u007f', Uint8Array.from([1])]])),
    (writer) => writer.proplist(new Map([['k', new Uint8Array(MAX_PROPERTY_BYTES + 1)]])),
    (writer) => writer.format_info({ encoding: 99 }),
  ]
  for (const write of cases) {
    const writer = create_writer()
    write(writer)
    assert.ok(writer.bytes() instanceof Error)
  }
})
