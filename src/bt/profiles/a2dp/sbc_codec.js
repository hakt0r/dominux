import { SBC_BLOCKS, SBC_CHANNEL_MODES, SBC_SAMPLING_FREQUENCY } from './constants.js'
import { channels_of, frame_length, samples_per_frame, validate_sbc_config } from './sbc_config.js'
import { BitReader, BitWriter, forward_dct, inverse_dct } from './sbc_dsp.js'

const SYNC_WORD = 0x9c
const MAX_BAND_BITS = 16

const code_of = (list, value) => list.indexOf(value)

export const encode_sbc_header = (config) => {
  const invalid = validate_sbc_config(config)
  if (invalid instanceof Error) return invalid
  const frequency = code_of(SBC_SAMPLING_FREQUENCY, config.sampling_frequency)
  const blocks = code_of(SBC_BLOCKS, config.blocks)
  const mode = code_of(SBC_CHANNEL_MODES, config.channel_mode)
  const allocation = config.allocation === 'loudness' ? 1 : 0
  const subbands = config.subbands === 8 ? 1 : 0
  return Uint8Array.of(
    SYNC_WORD,
    (frequency << 6) | (blocks << 4) | (mode << 2) | (allocation << 1) | subbands,
    config.bitpool & 0xff,
    0,
  )
}

export const parse_sbc_header = (bytes) => {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return new Error('sbc: frame header is too short')
  if (bytes[0] !== SYNC_WORD) return new Error('sbc: bad sync word')
  const byte1 = bytes[1]
  const frequency = SBC_SAMPLING_FREQUENCY[(byte1 >> 6) & 0x03]
  const blocks = SBC_BLOCKS[(byte1 >> 4) & 0x03]
  const channel_mode = SBC_CHANNEL_MODES[(byte1 >> 2) & 0x03]
  const allocation = ((byte1 >> 1) & 0x01) === 1 ? 'loudness' : 'snr'
  const subbands = (byte1 & 0x01) === 0 ? 4 : 8
  const bitpool = bytes[2]
  const config = { sampling_frequency: frequency, channel_mode, blocks, subbands, allocation, bitpool }
  const invalid = validate_sbc_config(config)
  return invalid instanceof Error ? invalid : config
}

const read_pcm = (pcm, channels, samples) => {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const data = Array.from({ length: channels }, () => new Float64Array(samples))
  for (let sample = 0; sample < samples; sample += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const offset = (sample * channels + channel) * 2
      data[channel][sample] = view.getInt16(offset, true)
    }
  }
  return data
}

const write_pcm = (data, channels, samples) => {
  const out = new Uint8Array(samples * channels * 2)
  const view = new DataView(out.buffer)
  for (let sample = 0; sample < samples; sample += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      const value = Math.max(-32768, Math.min(32767, Math.round(data[channel][sample])))
      view.setInt16((sample * channels + channel) * 2, value, true)
    }
  }
  return out
}

const analyse = (pcmData, config) => {
  const blocks = config.blocks
  const subbands = config.subbands
  const channels = pcmData.length
  const spectrum = Array.from({ length: channels }, () => Array.from({ length: blocks }, () => new Float64Array(subbands)))
  for (let channel = 0; channel < channels; channel += 1) {
    for (let block = 0; block < blocks; block += 1) {
      const slice = pcmData[channel].subarray(block * subbands, (block + 1) * subbands)
      spectrum[channel][block] = forward_dct(slice, subbands)
    }
  }
  return spectrum
}

const synthesise = (spectrum, config) => {
  const blocks = config.blocks
  const subbands = config.subbands
  const channels = spectrum.length
  const samples = blocks * subbands
  return Array.from({ length: channels }, (_, channel) => {
    const out = new Float64Array(samples)
    for (let block = 0; block < blocks; block += 1) {
      const slice = inverse_dct(spectrum[channel][block], subbands)
      out.set(slice, block * subbands)
    }
    return out
  })
}

const choose_joint = (spectrum, config) => {
  const channels = spectrum.length
  const subbands = config.subbands
  const joint = config.channel_mode === 'joint_stereo' && channels === 2
  if (!joint) return Array.from({ length: subbands }, () => false)
  return Array.from({ length: subbands }, (_, band) => {
    let leftEnergy = 0
    let sideEnergy = 0
    for (let block = 0; block < config.blocks; block += 1) {
      const mid = (spectrum[0][block][band] + spectrum[1][block][band]) / 2
      const side = (spectrum[0][block][band] - spectrum[1][block][band]) / 2
      leftEnergy += mid * mid
      sideEnergy += side * side
    }
    return sideEnergy < leftEnergy
  })
}

const apply_joint = (spectrum, join, config) => {
  if (spectrum.length !== 2 || !join.some((value) => value)) return spectrum
  const out = spectrum.map((channel) => channel.map((block) => Float64Array.from(block)))
  for (let band = 0; band < config.subbands; band += 1) {
    if (!join[band]) continue
    for (let block = 0; block < config.blocks; block += 1) {
      const left = spectrum[0][block][band]
      const right = spectrum[1][block][band]
      out[0][block][band] = (left + right) / 2
      out[1][block][band] = (left - right) / 2
    }
  }
  return out
}

const scale_factors_of = (spectrum, config) => {
  const channels = spectrum.length
  const out = Array.from({ length: channels }, () => new Uint8Array(config.subbands))
  for (let channel = 0; channel < channels; channel += 1) {
    for (let band = 0; band < config.subbands; band += 1) {
      let max = 0
      for (let block = 0; block < config.blocks; block += 1) {
        max = Math.max(max, Math.abs(spectrum[channel][block][band]))
      }
      out[channel][band] = max <= 0 ? 0 : Math.max(0, Math.min(15, Math.ceil(Math.log2(max + 1))))
    }
  }
  return out
}

const allocate_bits = (scaleFactors, config) => {
  const subbands = config.subbands
  const channels = scaleFactors.length
  const weights = Array.from({ length: subbands }, (_, band) => {
    let strongest = 0
    for (let channel = 0; channel < channels; channel += 1) strongest = Math.max(strongest, scaleFactors[channel][band])
    return 2 ** (strongest * 2)
  })
  const bits = new Array(subbands).fill(0)
  let remaining = config.bitpool
  while (remaining > 0) {
    let best = -1
    let best_score = -1
    for (let band = 0; band < subbands; band += 1) {
      if (bits[band] >= MAX_BAND_BITS) continue
      const score = weights[band] / (2 ** bits[band])
      if (score > best_score) {
        best_score = score
        best = band
      }
    }
    if (best < 0) break
    bits[best] += 1
    remaining -= 1
  }
  return { bits, leftover: remaining }
}

const split_joint_bits = (bits) => bits.map((value) => [Math.ceil(value / 2), Math.floor(value / 2)])

const quantise = (value, scale, bits) => {
  if (bits <= 0) return 0
  const levels = 2 ** (bits - 1)
  const step = scale / levels
  return Math.max(-levels, Math.min(levels - 1, Math.round(value / step)))
}

const dequantise = (value, scale, bits) => {
  if (bits <= 0) return 0
  const levels = 2 ** (bits - 1)
  return (value * scale) / levels
}

const signed_read = (raw, bits) => (raw >= 2 ** (bits - 1) ? raw - 2 ** bits : raw)

export const encode_sbc_frame = (pcm, config) => {
  const invalid = validate_sbc_config(config)
  if (invalid instanceof Error) return invalid
  const bytes = pcm instanceof Uint8Array ? pcm : Uint8Array.from(pcm ?? [])
  const channels = channels_of(config)
  const samples = samples_per_frame(config)
  const frameBytes = frame_length(config)
  if (bytes.length < samples * channels * 2) return new Error('sbc: PCM frame is too short')
  const pcmData = read_pcm(bytes, channels, samples)
  const spectrum = analyse(pcmData, config)
  const join = choose_joint(spectrum, config)
  const encoded = apply_joint(spectrum, join, config)
  const scaleFactors = scale_factors_of(encoded, config)
  const allocation = allocate_bits(scaleFactors, config)
  const joint = config.channel_mode === 'joint_stereo' && channels === 2
  const bandBits = joint ? split_joint_bits(allocation.bits) : allocation.bits
  const header = encode_sbc_header(config)
  if (header instanceof Error) return header
  const frame = new Uint8Array(frameBytes)
  frame.set(header, 0)
  const writer = new BitWriter(frame, 32)
  for (let band = 0; band < config.subbands; band += 1) {
    for (let channel = 0; channel < channels; channel += 1) writer.write(scaleFactors[channel][band], 4)
  }
  if (joint) {
    for (let band = 0; band < config.subbands; band += 1) writer.write(join[band] ? 1 : 0, 1)
  }
  const leftoverPerBlock = joint ? allocation.leftover : allocation.leftover * channels
  for (let block = 0; block < config.blocks; block += 1) {
    for (let band = 0; band < config.subbands; band += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        const count = joint ? bandBits[band][channel] : bandBits[band]
        const scale = 2 ** scaleFactors[channel][band]
        const value = quantise(encoded[channel][block][band], scale, count)
        writer.write(count > 0 ? (value < 0 ? 2 ** count + value : value) : 0, count)
      }
    }
    if (leftoverPerBlock > 0) writer.write(0, leftoverPerBlock)
  }
  return frame
}

export const decode_sbc_frame = (frame) => {
  const bytes = frame instanceof Uint8Array ? frame : Uint8Array.from(frame ?? [])
  const config = parse_sbc_header(bytes)
  if (config instanceof Error) return config
  const expected = frame_length(config)
  if (bytes.length < expected) return new Error('sbc: truncated frame')
  const channels = channels_of(config)
  const joint = config.channel_mode === 'joint_stereo' && channels === 2
  const reader = new BitReader(bytes, 32)
  const scaleFactors = Array.from({ length: channels }, () => new Uint8Array(config.subbands))
  for (let band = 0; band < config.subbands; band += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      scaleFactors[channel][band] = reader.read(4)
    }
  }
  const join = Array.from({ length: config.subbands }, () => false)
  if (joint) {
    for (let band = 0; band < config.subbands; band += 1) join[band] = reader.read(1) === 1
  }
  const allocation = allocate_bits(scaleFactors, config)
  const bandBits = joint ? split_joint_bits(allocation.bits) : allocation.bits
  const leftoverPerBlock = joint ? allocation.leftover : allocation.leftover * channels
  const spectrum = Array.from({ length: channels }, () => Array.from({ length: config.blocks }, () => new Float64Array(config.subbands)))
  for (let block = 0; block < config.blocks; block += 1) {
    for (let band = 0; band < config.subbands; band += 1) {
      for (let channel = 0; channel < channels; channel += 1) {
        const count = joint ? bandBits[band][channel] : bandBits[band]
        const raw = count > 0 ? reader.read(count) : 0
        const value = signed_read(raw, count)
        const scale = 2 ** scaleFactors[channel][band]
        spectrum[channel][block][band] = dequantise(value, scale, count)
      }
    }
    if (leftoverPerBlock > 0) reader.skip(leftoverPerBlock)
  }
  if (joint) {
    for (let band = 0; band < config.subbands; band += 1) {
      if (!join[band]) continue
      for (let block = 0; block < config.blocks; block += 1) {
        const mid = spectrum[0][block][band]
        const side = spectrum[1][block][band]
        spectrum[0][block][band] = mid + side
        spectrum[1][block][band] = mid - side
      }
    }
  }
  const time = synthesise(spectrum, config)
  const pcm = write_pcm(time, channels, samples_per_frame(config))
  return { config, channels, samples: samples_per_frame(config), pcm }
}

export const encode_sbc = (pcm, config) => {
  const invalid = validate_sbc_config(config)
  if (invalid instanceof Error) return invalid
  const bytes = pcm instanceof Uint8Array ? pcm : Uint8Array.from(pcm ?? [])
  const channels = channels_of(config)
  const samples = samples_per_frame(config)
  const framePcmBytes = samples * channels * 2
  const frames = Math.max(1, Math.ceil(bytes.length / framePcmBytes))
  const parts = []
  for (let index = 0; index < frames; index += 1) {
    const slice = new Uint8Array(framePcmBytes)
    slice.set(bytes.subarray(index * framePcmBytes, Math.min(bytes.length, (index + 1) * framePcmBytes)), 0)
    const encoded = encode_sbc_frame(slice, config)
    if (encoded instanceof Error) return encoded
    parts.push(encoded)
  }
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const decode_sbc = (bytes) => {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? [])
  const parts = []
  let offset = 0
  while (offset + 4 <= input.length) {
    const header = parse_sbc_header(input.subarray(offset))
    if (header instanceof Error) return header
    const length = frame_length(header)
    if (offset + length > input.length) return new Error('sbc: truncated frame')
    const decoded = decode_sbc_frame(input.subarray(offset, offset + length))
    if (decoded instanceof Error) return decoded
    parts.push(decoded.pcm)
    offset += length
  }
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

export const split_sbc_frames = (bytes) => {
  const input = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes ?? [])
  const frames = []
  let offset = 0
  while (offset + 4 <= input.length) {
    const header = parse_sbc_header(input.subarray(offset))
    if (header instanceof Error) return header
    const length = frame_length(header)
    if (offset + length > input.length) return new Error('sbc: truncated frame')
    frames.push({ config: header, frame: input.slice(offset, offset + length), offset, length })
    offset += length
  }
  return frames
}

