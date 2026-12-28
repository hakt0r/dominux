import {
  SBC_ALLOCATION_METHODS, SBC_BLOCKS, SBC_CHANNEL_MODES, SBC_SAMPLING_FREQUENCY, SBC_SUBBANDS,
} from './constants.js'

export const FREQUENCY_FLAGS = Object.freeze({
  16000: 0x80,
  32000: 0x40,
  44100: 0x20,
  48000: 0x10,
})

export const CHANNEL_MODE_FLAGS = Object.freeze({
  mono: 0x08,
  dual_channel: 0x04,
  stereo: 0x02,
  joint_stereo: 0x01,
})

export const BLOCK_FLAGS = Object.freeze({
  16: 0x80,
  12: 0x40,
  8: 0x20,
  4: 0x10,
})

export const SUBBAND_FLAGS = Object.freeze({
  8: 0x08,
  4: 0x04,
})

export const ALLOCATION_FLAGS = Object.freeze({
  snr: 0x01,
  loudness: 0x02,
})

export const DEFAULT_SBC_CAPABILITIES = Object.freeze({
  sampling_frequencies: Object.freeze([44100, 48000]),
  channel_modes: Object.freeze(['joint_stereo', 'stereo', 'dual_channel', 'mono']),
  blocks: Object.freeze([16, 12, 8, 4]),
  subbands: Object.freeze([8, 4]),
  allocation_methods: Object.freeze(['loudness', 'snr']),
  bitpool_min: 2,
  bitpool_max: 53,
})

export const DEFAULT_SBC_CONFIG = Object.freeze({
  sampling_frequency: 44100,
  channel_mode: 'joint_stereo',
  blocks: 16,
  subbands: 8,
  allocation: 'loudness',
  bitpool: 53,
})

const as_bytes = (value) => {
  if (value instanceof Uint8Array) return value
  if (Array.isArray(value)) return Uint8Array.from(value)
  return null
}

const flag_mask = (values, table) =>
  (values ?? []).reduce((mask, value) => mask | (table[value] ?? 0), 0)

const CAPABILITY_ORDER = Object.freeze({
  frequencies: [44100, 48000, 32000, 16000],
  channels: ['joint_stereo', 'stereo', 'dual_channel', 'mono'],
  blocks: [16, 12, 8, 4],
  subbands: [8, 4],
  allocation: ['loudness', 'snr'],
})

const flags_in = (mask, table, ordered) =>
  ordered.filter((value) => (mask & table[value]) !== 0)

const byte0 = (caps) => flag_mask(caps.sampling_frequencies, FREQUENCY_FLAGS) |
  flag_mask(caps.channel_modes, CHANNEL_MODE_FLAGS)

const byte1 = (caps) => flag_mask(caps.blocks, BLOCK_FLAGS) |
  flag_mask(caps.subbands, SUBBAND_FLAGS) |
  flag_mask(caps.allocation_methods, ALLOCATION_FLAGS)

export const encode_sbc_capabilities = (caps = DEFAULT_SBC_CAPABILITIES) => {
  const normalized = normalize_capabilities(caps)
  if (normalized instanceof Error) return normalized
  return Uint8Array.of(
    byte0(normalized),
    byte1(normalized),
    Math.max(0, Math.min(250, Number(normalized.bitpool_min))) & 0xff,
    Math.max(0, Math.min(250, Number(normalized.bitpool_max))) & 0xff,
  )
}

export const parse_sbc_capabilities = (input) => {
  let bytes = as_bytes(input)
  if (bytes === null) return new Error('sbc: capabilities must be bytes')
  if (bytes.length === 6) bytes = bytes.subarray(2)
  if (bytes.length !== 4) return new Error('sbc: capabilities must be 4 bytes')
  const sampling_frequencies = flags_in(bytes[0] & 0xf0, FREQUENCY_FLAGS, CAPABILITY_ORDER.frequencies)
  const channel_modes = flags_in(bytes[0] & 0x0f, CHANNEL_MODE_FLAGS, CAPABILITY_ORDER.channels)
  const blocks = flags_in(bytes[1] & 0xf0, BLOCK_FLAGS, CAPABILITY_ORDER.blocks)
  const subbands = flags_in(bytes[1] & 0x0c, SUBBAND_FLAGS, CAPABILITY_ORDER.subbands)
  const allocation_methods = flags_in(bytes[1] & 0x03, ALLOCATION_FLAGS, CAPABILITY_ORDER.allocation)
  const bitpool_min = bytes[2]
  const bitpool_max = bytes[3]
  if (sampling_frequencies.length === 0 || channel_modes.length === 0 || blocks.length === 0 ||
    subbands.length === 0 || allocation_methods.length === 0) {
    return new Error('sbc: empty capabilities')
  }
  if (bitpool_min > bitpool_max) return new Error('sbc: invalid bitpool range')
  return {
    sampling_frequencies,
    channel_modes,
    blocks,
    subbands,
    allocation_methods,
    bitpool_min,
    bitpool_max,
  }
}

export const normalize_capabilities = (input) => {
  if (input instanceof Error) return input
  if (input instanceof Uint8Array || Array.isArray(input)) return parse_sbc_capabilities(input)
  if (input === null || typeof input !== 'object') return new Error('sbc: invalid capabilities')
  const frequencies = input.sampling_frequencies ?? input.frequencies ??
    (input.sampling_frequency !== undefined ? [input.sampling_frequency] : DEFAULT_SBC_CAPABILITIES.sampling_frequencies)
  const modes = input.channel_modes ?? DEFAULT_SBC_CAPABILITIES.channel_modes
  const blocks = input.blocks ?? DEFAULT_SBC_CAPABILITIES.blocks
  const subbands = input.subbands ?? DEFAULT_SBC_CAPABILITIES.subbands
  const allocations = input.allocation_methods ??
    (input.allocation !== undefined ? [input.allocation] : DEFAULT_SBC_CAPABILITIES.allocation_methods)
  const min = Number(input.bitpool_min ?? input.min_bitpool ?? DEFAULT_SBC_CAPABILITIES.bitpool_min)
  const max = Number(input.bitpool_max ?? input.max_bitpool ?? DEFAULT_SBC_CAPABILITIES.bitpool_max)
  const normalized = {
    sampling_frequencies: [...frequencies].map(Number).filter((value) => SBC_SAMPLING_FREQUENCY.includes(value)),
    channel_modes: [...modes].filter((value) => SBC_CHANNEL_MODES.includes(value)),
    blocks: [...blocks].map(Number).filter((value) => SBC_BLOCKS.includes(value)),
    subbands: [...subbands].map(Number).filter((value) => SBC_SUBBANDS.includes(value)),
    allocation_methods: [...allocations].filter((value) => SBC_ALLOCATION_METHODS.includes(value)),
    bitpool_min: Number.isInteger(min) ? min : DEFAULT_SBC_CAPABILITIES.bitpool_min,
    bitpool_max: Number.isInteger(max) ? max : DEFAULT_SBC_CAPABILITIES.bitpool_max,
  }
  if (normalized.sampling_frequencies.length === 0 || normalized.channel_modes.length === 0 ||
    normalized.blocks.length === 0 || normalized.subbands.length === 0 ||
    normalized.allocation_methods.length === 0) {
    return new Error('sbc: empty capabilities')
  }
  if (normalized.bitpool_min < 2 || normalized.bitpool_max > 250 ||
    normalized.bitpool_min > normalized.bitpool_max) {
    return new Error('sbc: invalid bitpool range')
  }
  return normalized
}

export const validate_sbc_config = (config) => {
  if (config === null || typeof config !== 'object') return new Error('sbc: invalid config')
  if (!SBC_SAMPLING_FREQUENCY.includes(config.sampling_frequency)) return new Error('sbc: unsupported rate')
  if (!SBC_CHANNEL_MODES.includes(config.channel_mode)) return new Error('sbc: unsupported channel mode')
  if (!SBC_BLOCKS.includes(config.blocks)) return new Error('sbc: unsupported block length')
  if (!SBC_SUBBANDS.includes(config.subbands)) return new Error('sbc: unsupported subband count')
  if (!SBC_ALLOCATION_METHODS.includes(config.allocation)) return new Error('sbc: unsupported allocation')
  if (!Number.isInteger(config.bitpool) || config.bitpool < 2 || config.bitpool > 250) {
    return new Error('sbc: invalid bitpool')
  }
  return null
}

export const channels_of = (config) => (config?.channel_mode === 'mono' ? 1 : 2)

export const samples_per_frame = (config) => config.blocks * config.subbands

export const frame_length = (config) => {
  const channels = channels_of(config)
  const scale_bytes = (4 * config.subbands * channels) / 8
  const joint = config.channel_mode === 'joint_stereo' && channels === 2
  const audio_bits = joint
    ? config.subbands + config.blocks * config.bitpool
    : config.blocks * channels * config.bitpool
  return 4 + scale_bytes + Math.ceil(audio_bits / 8)
}

const pick = (local, remote, preferred, fallback) => {
  const allowed = new Set(remote.filter((value) => local.includes(value)))
  const order = [...(preferred ?? []).filter((value) => allowed.has(value)),
    ...fallback.filter((value) => allowed.has(value))]
  for (const value of local) if (allowed.has(value) && !order.includes(value)) order.push(value)
  return order[0] ?? null
}

export const negotiate_sbc = (localInput = DEFAULT_SBC_CAPABILITIES, remoteInput = DEFAULT_SBC_CAPABILITIES, options = {}) => {
  const local = normalize_capabilities(localInput)
  if (local instanceof Error) return local
  const remote = normalize_capabilities(remoteInput)
  if (remote instanceof Error) return remote
  const sampling_frequency = pick(
    local.sampling_frequencies,
    remote.sampling_frequencies,
    options.preferred_frequency ? [options.preferred_frequency] : [44100, 48000],
    SBC_SAMPLING_FREQUENCY.slice().reverse(),
  )
  if (sampling_frequency === null) return new Error('sbc: no common sampling frequency')
  const channel_mode = pick(
    local.channel_modes,
    remote.channel_modes,
    options.preferred_channel_mode ? [options.preferred_channel_mode] : ['joint_stereo', 'stereo', 'dual_channel', 'mono'],
    SBC_CHANNEL_MODES,
  )
  if (channel_mode === null) return new Error('sbc: no common channel mode')
  const blocks = pick(local.blocks, remote.blocks, [16, 12, 8, 4], SBC_BLOCKS)
  if (blocks === null) return new Error('sbc: no common block length')
  const subbands = pick(local.subbands, remote.subbands, [8, 4], SBC_SUBBANDS)
  if (subbands === null) return new Error('sbc: no common subband count')
  const allocation = pick(local.allocation_methods, remote.allocation_methods, ['loudness', 'snr'], SBC_ALLOCATION_METHODS)
  if (allocation === null) return new Error('sbc: no common allocation method')
  const bitpool_min = Math.max(local.bitpool_min, remote.bitpool_min)
  const bitpool_max = Math.min(local.bitpool_max, remote.bitpool_max)
  if (bitpool_min > bitpool_max) return new Error('sbc: no common bitpool range')
  const base = { sampling_frequency, channel_mode, blocks, subbands, allocation, bitpool: bitpool_max }
  const max_bytes = Number.isFinite(Number(options.max_frame_bytes))
    ? Number(options.max_frame_bytes)
    : null
  if (max_bytes === null) return base
  for (let bitpool = bitpool_max; bitpool >= bitpool_min; bitpool -= 1) {
    const candidate = { ...base, bitpool }
    if (frame_length(candidate) <= max_bytes) return candidate
  }
  return new Error('sbc: no bitpool fits the frame budget')
}

export const encode_sbc_codec_capability = (caps = DEFAULT_SBC_CAPABILITIES) => {
  const encoded = encode_sbc_capabilities(caps)
  if (encoded instanceof Error) return encoded
  return Uint8Array.of(0x00, 0x00, ...encoded)
}

export const parse_sbc_codec_capability = (input) => {
  const bytes = as_bytes(input)
  if (bytes === null) return new Error('sbc: codec capability must be bytes')
  if (bytes.length === 6) return parse_sbc_capabilities(bytes.subarray(2))
  return parse_sbc_capabilities(bytes)
}
