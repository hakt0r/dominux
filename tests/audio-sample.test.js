// audio sample — sample spec, channel map, cvolume codecs and cubic volume maths.

import { assert, test } from 'test:runner'
import {
  CHANNEL_POSITION_FRONT_CENTER,
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_LFE,
  CHANNEL_POSITION_MONO,
  CHANNEL_POSITION_REAR_LEFT,
  CHANNEL_POSITION_REAR_RIGHT,
  CHANNEL_POSITION_SIDE_LEFT,
  CHANNEL_POSITION_SIDE_RIGHT,
  SAMPLE_ALAW,
  SAMPLE_FLOAT32LE,
  SAMPLE_INVALID,
  SAMPLE_MAX,
  SAMPLE_S16LE,
  SAMPLE_S24LE,
  SAMPLE_S32LE,
  SAMPLE_U8,
  SAMPLE_ULAW,
  VOLUME_INVALID,
  VOLUME_MAX,
  VOLUME_MUTED,
  VOLUME_NORM,
} from '../src/audio/pulse/constants.js'
import {
  decode_channel_map,
  decode_cvolume,
  decode_sample_spec,
  encode_channel_map,
  encode_cvolume,
  encode_sample_spec,
  linear_to_volume,
  percent_to_volume,
  sample_width,
  uniform_cvolume,
  valid_channel_map,
  valid_cvolume,
  valid_sample_spec,
  volume_to_linear,
  volume_to_percent,
} from '../src/audio/pulse/sample.js'
import { percent_of, volume_of } from '../src/tray/audio/scale.js'

const TO_HEX = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')

test('sample format widths cover every PulseAudio format', () => {
  assert.equal(sample_width(SAMPLE_U8), 1)
  assert.equal(sample_width(SAMPLE_ALAW), 1)
  assert.equal(sample_width(SAMPLE_ULAW), 1)
  assert.equal(sample_width(SAMPLE_S16LE), 2)
  assert.equal(sample_width(SAMPLE_FLOAT32LE), 4)
  assert.equal(sample_width(SAMPLE_S32LE), 4)
  assert.equal(sample_width(SAMPLE_S24LE), 3)
  assert.equal(sample_width(SAMPLE_MAX), null)
  assert.equal(sample_width(SAMPLE_INVALID), null)
})

test('sample spec golden bytes and edge validation', () => {
  const spec = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
  const bytes = encode_sample_spec(spec)
  assert.equal(TO_HEX(bytes), '03 02 00 00 bb 80')
  const decoded = decode_sample_spec(bytes)
  assert.ok(decoded.ok)
  assert.deepEqual(decoded.value, spec)
  assert.equal(decoded.next, 6)
  const float = { format: SAMPLE_FLOAT32LE, channels: 1, rate: 44100 }
  assert.deepEqual(decode_sample_spec(encode_sample_spec(float)).value, float)
  for (let length = 0; length < 6; length += 1) {
    const result = decode_sample_spec(bytes.slice(0, length))
    assert.equal(result.partial, true)
  }
  const bad_specs = [
    { format: SAMPLE_MAX, channels: 2, rate: 48000 },
    { format: SAMPLE_INVALID, channels: 2, rate: 48000 },
    { format: SAMPLE_S16LE, channels: 0, rate: 48000 },
    { format: SAMPLE_S16LE, channels: 33, rate: 48000 },
    { format: SAMPLE_S16LE, channels: 2, rate: 0 },
    { format: SAMPLE_S16LE, channels: 2, rate: 775681 },
    { format: SAMPLE_S16LE, channels: 2, rate: 48000.5 },
    null,
  ]
  for (const bad of bad_specs) {
    assert.ok(encode_sample_spec(bad) instanceof Error)
    assert.ok(!valid_sample_spec(bad))
  }
  assert.ok(valid_sample_spec({ format: SAMPLE_S16LE, channels: 2, rate: 775680 }))
  assert.ok(decode_sample_spec(Uint8Array.from([13, 2, 0, 0, 0xbb, 0x80])).error instanceof Error)
  assert.ok(decode_sample_spec(Uint8Array.from([3, 0, 0, 0, 0xbb, 0x80])).error instanceof Error)
  assert.ok(decode_sample_spec('nope').error instanceof Error)
  assert.equal(decode_sample_spec(bytes, 1).partial, true)
  assert.ok(decode_sample_spec(bytes, 7).error instanceof Error)
})

test('channel map golden bytes and channel position checks', () => {
  const stereo = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
  const bytes = encode_channel_map(stereo)
  assert.equal(TO_HEX(bytes), '02 01 02')
  const decoded = decode_channel_map(bytes)
  assert.ok(decoded.ok)
  assert.deepEqual(decoded.value, stereo)
  assert.equal(decoded.next, 3)
  const surround = {
    channels: 6,
    positions: [
      CHANNEL_POSITION_FRONT_LEFT,
      CHANNEL_POSITION_FRONT_RIGHT,
      CHANNEL_POSITION_FRONT_CENTER,
      CHANNEL_POSITION_LFE,
      CHANNEL_POSITION_SIDE_LEFT,
      CHANNEL_POSITION_REAR_LEFT,
    ],
  }
  assert.deepEqual(decode_channel_map(encode_channel_map(surround)).value, surround)
  const mono = encode_channel_map({ channels: 1, positions: [CHANNEL_POSITION_MONO] })
  assert.equal(TO_HEX(mono), '01 00')
  const bad_maps = [
    { channels: 0, positions: [] },
    { channels: 33, positions: new Array(33).fill(0) },
    { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT] },
    { channels: 1, positions: [51] },
    { channels: 1, positions: [-1] },
    { channels: 1, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] },
    null,
  ]
  for (const bad of bad_maps) {
    assert.ok(encode_channel_map(bad) instanceof Error)
    assert.ok(!valid_channel_map(bad))
  }
  assert.ok(decode_channel_map(Uint8Array.from([0])).error instanceof Error)
  assert.ok(decode_channel_map(Uint8Array.from([33])).error instanceof Error)
  assert.ok(decode_channel_map(Uint8Array.from([2, 1, 51])).error instanceof Error)
  assert.equal(decode_channel_map(Uint8Array.from([2, 1])).partial, true)
})

test('cvolume golden bytes, uniform helper and validation', () => {
  const stereo = { channels: 2, values: [VOLUME_NORM, 0x8000] }
  const bytes = encode_cvolume(stereo)
  assert.equal(TO_HEX(bytes), '02 00 01 00 00 00 00 80 00')
  const decoded = decode_cvolume(bytes)
  assert.ok(decoded.ok)
  assert.deepEqual(decoded.value, stereo)
  assert.equal(decoded.next, 9)
  assert.deepEqual(uniform_cvolume(2, VOLUME_NORM), { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] })
  assert.ok(uniform_cvolume(0, VOLUME_NORM) instanceof Error)
  assert.ok(uniform_cvolume(2, VOLUME_MAX + 1) instanceof Error)
  const bad = [
    { channels: 0, values: [] },
    { channels: 2, values: [VOLUME_NORM] },
    { channels: 1, values: [VOLUME_MAX + 1] },
    { channels: 1, values: [VOLUME_INVALID] },
    { channels: 1, values: [-1] },
    null,
  ]
  for (const value of bad) {
    assert.ok(encode_cvolume(value) instanceof Error)
    assert.ok(!valid_cvolume(value))
  }
  assert.ok(decode_cvolume(Uint8Array.from([1, 0x80, 0, 0, 0])).error instanceof Error)
  assert.equal(decode_cvolume(Uint8Array.from([2, 0, 0, 0, 1])).partial, true)
  assert.ok(decode_cvolume(Uint8Array.from([0])).error instanceof Error)
})

test('volume constants match the PulseAudio definitions', () => {
  assert.equal(VOLUME_MUTED, 0)
  assert.equal(VOLUME_NORM, 0x10000)
  assert.equal(VOLUME_MAX, 0x7fffffff)
  assert.equal(VOLUME_INVALID, 0xffffffff)
})

test('cubic volume conversion agrees with the tray scale helper', () => {
  for (const percent of [0, 50, 100, 150]) {
    assert.equal(volume_to_linear(percent_to_volume(percent)), volume_of(percent))
  }
  for (let percent = 0; percent <= 150; percent += 1) {
    assert.equal(volume_to_percent(linear_to_volume(volume_of(percent))), percent)
  }
  for (const linear of [0, 0.001, 0.0688, 0.125, 0.5, 1, 3.375]) {
    assert.equal(volume_to_percent(linear_to_volume(linear)), percent_of(linear))
  }
  assert.equal(volume_to_linear(VOLUME_NORM), 1)
  assert.equal(volume_to_linear(VOLUME_NORM / 2), 0.125)
  assert.equal(volume_to_linear(VOLUME_MUTED), 0)
  assert.equal(linear_to_volume(0.125), VOLUME_NORM / 2)
  assert.equal(linear_to_volume(1), VOLUME_NORM)
  assert.equal(volume_to_percent(VOLUME_NORM), 100)
  assert.equal(percent_to_volume(50), VOLUME_NORM / 2)
})

test('volume edge inputs are clamped or zeroed, never NaN', () => {
  assert.equal(volume_to_linear(-1), 0)
  assert.equal(volume_to_linear(1.5), 0)
  assert.equal(volume_to_linear(VOLUME_INVALID), 0)
  assert.equal(volume_to_linear(VOLUME_MAX + 1), 0)
  assert.ok(Number.isFinite(volume_to_linear(VOLUME_MAX)))
  assert.equal(linear_to_volume(-1), 0)
  assert.equal(linear_to_volume(NaN), 0)
  assert.equal(linear_to_volume(Infinity), 0)
  assert.equal(linear_to_volume('loud'), 0)
  assert.equal(linear_to_volume(1e30), VOLUME_MAX)
  assert.equal(percent_to_volume(-5), 0)
  assert.equal(percent_to_volume(NaN), 0)
  assert.equal(percent_to_volume(1e9), VOLUME_MAX)
  assert.equal(volume_to_percent(-1), 0)
  assert.equal(volume_to_percent(VOLUME_INVALID), 0)
  assert.equal(volume_to_percent(VOLUME_MAX), Math.round((VOLUME_MAX / VOLUME_NORM) * 100))
})
