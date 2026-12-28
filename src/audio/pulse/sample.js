// sample — Pulse sample spec, channel map, cvolume and cubic volume maths.

import {
  CHANNELS_MAX,
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_MAX,
  CHANNEL_POSITION_MONO,
  RATE_MAX_EXTENDED,
  SAMPLE_FLOAT32LE,
  SAMPLE_MAX,
  SAMPLE_S16LE,
  SAMPLE_S24_32LE,
  SAMPLE_S32LE,
  SAMPLE_WIDTHS,
  VOLUME_MAX,
  VOLUME_MUTED,
  VOLUME_NORM,
} from './constants.js'

const ok = (value, next) => ({ ok: true, value, next })
const partial = () => ({ ok: false, partial: true })
const failure = (message) => ({ ok: false, partial: false, error: new Error(`pulse: ${message}`) })

const read_u32 = (bytes, at) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0

const write_u32 = (bytes, at, value) => {
  bytes[at] = (value >>> 24) & 0xff
  bytes[at + 1] = (value >>> 16) & 0xff
  bytes[at + 2] = (value >>> 8) & 0xff
  bytes[at + 3] = value & 0xff
}

const buffer_error = (bytes, offset) => {
  if (!(bytes instanceof Uint8Array)) return failure('expected a Uint8Array')
  if (!Number.isInteger(offset) || offset < 0 || offset > bytes.length) return failure('offset out of range')
  return null
}

const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const finite = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

export const valid_sample_format = (format) => Number.isInteger(format) && format >= 0 && format < SAMPLE_MAX
export const valid_channels = (channels) => Number.isInteger(channels) && channels > 0 && channels <= CHANNELS_MAX
export const valid_sample_rate = (rate) =>
  Number.isInteger(rate) && rate > 0 && rate <= RATE_MAX_EXTENDED

export const valid_sample_spec = (spec) =>
  is_object(spec) &&
  valid_sample_format(spec.format) &&
  valid_channels(spec.channels) &&
  valid_sample_rate(spec.rate)

export const sample_width = (format) =>
  valid_sample_format(format) ? SAMPLE_WIDTHS[format] : null

export const valid_channel_position = (position) =>
  Number.isInteger(position) && position >= 0 && position < CHANNEL_POSITION_MAX

export const valid_channel_map = (map) =>
  is_object(map) &&
  valid_channels(map.channels) &&
  Array.isArray(map.positions) &&
  map.positions.length === map.channels &&
  map.positions.every(valid_channel_position)

export const valid_volume = (volume) =>
  Number.isInteger(volume) && volume >= VOLUME_MUTED && volume <= VOLUME_MAX

export const valid_cvolume = (cvolume) =>
  is_object(cvolume) &&
  valid_channels(cvolume.channels) &&
  Array.isArray(cvolume.values) &&
  cvolume.values.length === cvolume.channels &&
  cvolume.values.every(valid_volume)

export const encode_sample_spec = (spec) => {
  if (!valid_sample_spec(spec)) return new Error('pulse: invalid sample spec')
  const bytes = new Uint8Array(6)
  bytes[0] = spec.format
  bytes[1] = spec.channels
  write_u32(bytes, 2, spec.rate)
  return bytes
}

export const decode_sample_spec = (bytes, offset = 0) => {
  const bad = buffer_error(bytes, offset)
  if (bad !== null) return bad
  if (offset + 6 > bytes.length) return partial()
  const spec = { format: bytes[offset], channels: bytes[offset + 1], rate: read_u32(bytes, offset + 2) }
  if (!valid_sample_spec(spec)) return failure('invalid sample spec')
  return ok(spec, offset + 6)
}

export const encode_channel_map = (map) => {
  if (!valid_channel_map(map)) return new Error('pulse: invalid channel map')
  const bytes = new Uint8Array(1 + map.channels)
  bytes[0] = map.channels
  map.positions.forEach((position, index) => {
    bytes[1 + index] = position
  })
  return bytes
}

export const decode_channel_map = (bytes, offset = 0) => {
  const bad = buffer_error(bytes, offset)
  if (bad !== null) return bad
  if (offset + 1 > bytes.length) return partial()
  const channels = bytes[offset]
  if (!valid_channels(channels)) return failure('invalid channel count')
  if (offset + 1 + channels > bytes.length) return partial()
  const positions = []
  for (let index = 0; index < channels; index += 1) {
    const position = bytes[offset + 1 + index]
    if (!valid_channel_position(position)) return failure('invalid channel position')
    positions.push(position)
  }
  return ok({ channels, positions }, offset + 1 + channels)
}

export const encode_cvolume = (cvolume) => {
  if (!valid_cvolume(cvolume)) return new Error('pulse: invalid cvolume')
  const bytes = new Uint8Array(1 + 4 * cvolume.channels)
  bytes[0] = cvolume.channels
  cvolume.values.forEach((value, index) => {
    write_u32(bytes, 1 + 4 * index, value)
  })
  return bytes
}

export const decode_cvolume = (bytes, offset = 0) => {
  const bad = buffer_error(bytes, offset)
  if (bad !== null) return bad
  if (offset + 1 > bytes.length) return partial()
  const channels = bytes[offset]
  if (!valid_channels(channels)) return failure('invalid channel count')
  const end = offset + 1 + 4 * channels
  if (end > bytes.length) return partial()
  const values = []
  for (let index = 0; index < channels; index += 1) {
    const value = read_u32(bytes, offset + 1 + 4 * index)
    if (!valid_volume(value)) return failure('invalid cvolume value')
    values.push(value)
  }
  return ok({ channels, values }, end)
}

export const uniform_cvolume = (channels, volume) => {
  if (!valid_channels(channels)) return new Error('pulse: invalid channel count')
  if (!valid_volume(volume)) return new Error('pulse: invalid volume')
  return { channels, values: Array.from({ length: channels }, () => volume) }
}

export const volume_to_linear = (volume) => {
  if (!valid_volume(volume) || volume === VOLUME_MUTED) return 0
  if (volume === VOLUME_NORM) return 1
  const fraction = volume / VOLUME_NORM
  return fraction * fraction * fraction
}

export const linear_to_volume = (linear) => {
  const amplitude = Math.max(0, finite(linear))
  if (amplitude === 0) return VOLUME_MUTED
  const scaled = Math.round(Math.cbrt(amplitude) * VOLUME_NORM)
  return Math.max(VOLUME_MUTED, Math.min(VOLUME_MAX, scaled))
}

export const volume_to_percent = (volume) => {
  if (!valid_volume(volume)) return 0
  return Math.round((volume / VOLUME_NORM) * 100)
}

export const percent_to_volume = (percent) => {
  const value = finite(percent)
  const scaled = Math.round((value / 100) * VOLUME_NORM)
  return Math.max(VOLUME_MUTED, Math.min(VOLUME_MAX, scaled))
}

export const M1_SAMPLE_FORMATS = Object.freeze([
  SAMPLE_S16LE,
  SAMPLE_S24_32LE,
  SAMPLE_S32LE,
  SAMPLE_FLOAT32LE,
])

export const supported_sample_format = (format) => M1_SAMPLE_FORMATS.includes(format)

export const valid_m1_channels = (channels) => channels === 1 || channels === 2

export const valid_m1_sample_spec = (spec) =>
  valid_sample_spec(spec) &&
  supported_sample_format(spec.format) &&
  valid_m1_channels(spec.channels) &&
  spec.rate >= 8000 &&
  spec.rate <= 192000

export const valid_m1_channel_map = (map, channels = null) => {
  if (!valid_channel_map(map)) return false
  if (!valid_m1_channels(map.channels)) return false
  if (channels !== null && map.channels !== channels) return false
  if (map.channels === 1) return map.positions[0] === CHANNEL_POSITION_MONO
  return map.positions[0] === CHANNEL_POSITION_FRONT_LEFT &&
    map.positions[1] === CHANNEL_POSITION_FRONT_RIGHT
}

export const cvolume_to_linear = (cvolume) => {
  if (!valid_cvolume(cvolume)) return null
  return cvolume.values.map(volume_to_linear)
}

export const cvolume_average_linear = (cvolume) => {
  const values = cvolume_to_linear(cvolume)
  if (values === null) return 0
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

export const linear_to_cvolume = (channels, linear) => {
  if (!valid_channels(channels)) return new Error('pulse: invalid channel count')
  const values = Array.isArray(linear)
    ? Array.from({ length: channels }, (_, index) => linear[index] ?? linear[0] ?? 0)
    : Array.from({ length: channels }, () => linear)
  return { channels, values: values.map((value) => linear_to_volume(value)) }
}
