// spa_format — typed SPA parameter pods and Pulse/SPA format mapping.

import {
  SAMPLE_S16LE,
  SAMPLE_FLOAT32LE,
  SAMPLE_S32LE,
  SAMPLE_S24_32LE,
  CHANNEL_POSITION_MONO,
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  CHANNEL_POSITION_FRONT_CENTER,
  CHANNEL_POSITION_REAR_CENTER,
  CHANNEL_POSITION_REAR_LEFT,
  CHANNEL_POSITION_REAR_RIGHT,
  CHANNEL_POSITION_LFE,
  CHANNEL_POSITION_FRONT_LEFT_OF_CENTER,
  CHANNEL_POSITION_FRONT_RIGHT_OF_CENTER,
  CHANNEL_POSITION_SIDE_LEFT,
  CHANNEL_POSITION_SIDE_RIGHT,
  CHANNEL_POSITION_TOP_CENTER,
  CHANNEL_POSITION_TOP_FRONT_LEFT,
  CHANNEL_POSITION_TOP_FRONT_RIGHT,
  CHANNEL_POSITION_TOP_FRONT_CENTER,
  CHANNEL_POSITION_TOP_REAR_LEFT,
  CHANNEL_POSITION_TOP_REAR_RIGHT,
  CHANNEL_POSITION_TOP_REAR_CENTER,
  CHANNEL_POSITION_AUX0,
} from '../pulse/constants.js'
import {
  SPA_TYPE_Object,
  SPA_TYPE_Id,
  SPA_TYPE_Int,
  SPA_TYPE_Float,
  SPA_TYPE_Bool,
  SPA_TYPE_Array,
  SPA_TYPE_Choice,
  SPA_TYPE_OBJECT_PropInfo,
  SPA_TYPE_OBJECT_Props,
  SPA_TYPE_OBJECT_Format,
  SPA_TYPE_OBJECT_ParamBuffers,
  SPA_TYPE_OBJECT_ParamMeta,
  SPA_TYPE_OBJECT_ParamIO,
  SPA_TYPE_COMMAND_Node,
  SPA_CHOICE_Range,
  SPA_CHOICE_Enum,
  SPA_CHOICE_Flags,
  SPA_PARAM_PropInfo,
  SPA_PARAM_Props,
  SPA_PARAM_Meta,
  SPA_PARAM_IO,
  SPA_MEDIA_TYPE_audio,
  SPA_MEDIA_SUBTYPE_raw,
  SPA_FORMAT_mediaType,
  SPA_FORMAT_mediaSubtype,
  SPA_FORMAT_AUDIO_format,
  SPA_FORMAT_AUDIO_flags,
  SPA_FORMAT_AUDIO_rate,
  SPA_FORMAT_AUDIO_channels,
  SPA_FORMAT_AUDIO_position,
  SPA_AUDIO_FORMAT_UNKNOWN,
  SPA_AUDIO_FORMAT_S16_LE,
  SPA_AUDIO_FORMAT_S16_BE,
  SPA_AUDIO_FORMAT_S24_32_LE,
  SPA_AUDIO_FORMAT_S32_LE,
  SPA_AUDIO_FORMAT_S32_BE,
  SPA_AUDIO_FORMAT_F32_LE,
  SPA_AUDIO_FORMAT_F32_BE,
  SPA_AUDIO_CHANNEL_MONO,
  SPA_AUDIO_CHANNEL_FL,
  SPA_AUDIO_CHANNEL_FR,
  SPA_AUDIO_CHANNEL_FC,
  SPA_AUDIO_CHANNEL_LFE,
  SPA_AUDIO_CHANNEL_SL,
  SPA_AUDIO_CHANNEL_SR,
  SPA_AUDIO_CHANNEL_RC,
  SPA_AUDIO_CHANNEL_RL,
  SPA_AUDIO_CHANNEL_RR,
  SPA_AUDIO_CHANNEL_AUX0,
  SPA_PROP_volume,
  SPA_PROP_mute,
  SPA_PROP_channelVolumes,
  SPA_PROP_channelMap,
  SPA_PROP_monitorMute,
  SPA_PROP_monitorVolumes,
  SPA_PROP_softMute,
  SPA_PROP_softVolumes,
  SPA_PROP_INFO_id,
  SPA_PROP_INFO_name,
  SPA_PROP_INFO_type,
  SPA_PROP_INFO_description,
  SPA_PARAM_BUFFERS_buffers,
  SPA_PARAM_BUFFERS_blocks,
  SPA_PARAM_BUFFERS_size,
  SPA_PARAM_BUFFERS_stride,
  SPA_PARAM_BUFFERS_align,
  SPA_PARAM_BUFFERS_dataType,
  SPA_PARAM_BUFFERS_metaType,
  SPA_PARAM_META_type,
  SPA_PARAM_META_size,
  SPA_PARAM_IO_id,
  SPA_PARAM_IO_size,
  SPA_DATA_MemPtr,
  SPA_DATA_MemFd,
} from './constants.js'
import {
  array_pod,
  bool_pod,
  choice_pod,
  float_pod,
  id_pod,
  int_pod,
  is_none_pod,
  object_pod,
  parse_pod,
  pod_first_value,
  pod_prop,
  pod_prop_value,
  prop,
  string_pod,
} from './pod.js'

const the_error = (error) => error

const PULSE_TO_SPA = Object.freeze({
  [SAMPLE_S16LE]: SPA_AUDIO_FORMAT_S16_LE,
  [SAMPLE_S24_32LE]: SPA_AUDIO_FORMAT_S24_32_LE,
  [SAMPLE_S32LE]: SPA_AUDIO_FORMAT_S32_LE,
  [SAMPLE_FLOAT32LE]: SPA_AUDIO_FORMAT_F32_LE,
})

const SPA_TO_PULSE = Object.freeze({
  [SPA_AUDIO_FORMAT_S16_LE]: SAMPLE_S16LE,
  [SPA_AUDIO_FORMAT_S16_BE]: SAMPLE_S16LE,
  [SPA_AUDIO_FORMAT_S24_32_LE]: SAMPLE_S24_32LE,
  [SPA_AUDIO_FORMAT_S32_LE]: SAMPLE_S32LE,
  [SPA_AUDIO_FORMAT_S32_BE]: SAMPLE_S32LE,
  [SPA_AUDIO_FORMAT_F32_LE]: SAMPLE_FLOAT32LE,
  [SPA_AUDIO_FORMAT_F32_BE]: SAMPLE_FLOAT32LE,
})

const PULSE_TO_SPA_POS = Object.freeze({
  [CHANNEL_POSITION_MONO]: SPA_AUDIO_CHANNEL_MONO,
  [CHANNEL_POSITION_FRONT_LEFT]: SPA_AUDIO_CHANNEL_FL,
  [CHANNEL_POSITION_FRONT_RIGHT]: SPA_AUDIO_CHANNEL_FR,
  [CHANNEL_POSITION_FRONT_CENTER]: SPA_AUDIO_CHANNEL_FC,
  [CHANNEL_POSITION_REAR_CENTER]: SPA_AUDIO_CHANNEL_RC,
  [CHANNEL_POSITION_REAR_LEFT]: SPA_AUDIO_CHANNEL_RL,
  [CHANNEL_POSITION_REAR_RIGHT]: SPA_AUDIO_CHANNEL_RR,
  [CHANNEL_POSITION_LFE]: SPA_AUDIO_CHANNEL_LFE,
  [CHANNEL_POSITION_FRONT_LEFT_OF_CENTER]: 9,
  [CHANNEL_POSITION_FRONT_RIGHT_OF_CENTER]: 10,
  [CHANNEL_POSITION_SIDE_LEFT]: SPA_AUDIO_CHANNEL_SL,
  [CHANNEL_POSITION_SIDE_RIGHT]: SPA_AUDIO_CHANNEL_SR,
  [CHANNEL_POSITION_TOP_CENTER]: 14,
  [CHANNEL_POSITION_TOP_FRONT_LEFT]: 15,
  [CHANNEL_POSITION_TOP_FRONT_CENTER]: 16,
  [CHANNEL_POSITION_TOP_FRONT_RIGHT]: 17,
  [CHANNEL_POSITION_TOP_REAR_LEFT]: 18,
  [CHANNEL_POSITION_TOP_REAR_CENTER]: 19,
  [CHANNEL_POSITION_TOP_REAR_RIGHT]: 20,
})

const SPA_TO_PULSE_POS = Object.freeze({
  [SPA_AUDIO_CHANNEL_MONO]: CHANNEL_POSITION_MONO,
  [SPA_AUDIO_CHANNEL_FL]: CHANNEL_POSITION_FRONT_LEFT,
  [SPA_AUDIO_CHANNEL_FR]: CHANNEL_POSITION_FRONT_RIGHT,
  [SPA_AUDIO_CHANNEL_FC]: CHANNEL_POSITION_FRONT_CENTER,
  [SPA_AUDIO_CHANNEL_LFE]: CHANNEL_POSITION_LFE,
  [SPA_AUDIO_CHANNEL_SL]: CHANNEL_POSITION_SIDE_LEFT,
  [SPA_AUDIO_CHANNEL_SR]: CHANNEL_POSITION_SIDE_RIGHT,
  [SPA_AUDIO_CHANNEL_RC]: CHANNEL_POSITION_REAR_CENTER,
  [SPA_AUDIO_CHANNEL_RL]: CHANNEL_POSITION_REAR_LEFT,
  [SPA_AUDIO_CHANNEL_RR]: CHANNEL_POSITION_REAR_RIGHT,
  9: CHANNEL_POSITION_FRONT_LEFT_OF_CENTER,
  10: CHANNEL_POSITION_FRONT_RIGHT_OF_CENTER,
  14: CHANNEL_POSITION_TOP_CENTER,
  15: CHANNEL_POSITION_TOP_FRONT_LEFT,
  16: CHANNEL_POSITION_TOP_FRONT_CENTER,
  17: CHANNEL_POSITION_TOP_FRONT_RIGHT,
  18: CHANNEL_POSITION_TOP_REAR_LEFT,
  19: CHANNEL_POSITION_TOP_REAR_CENTER,
  20: CHANNEL_POSITION_TOP_REAR_RIGHT,
})

export const pulse_to_spa_format = (format) => PULSE_TO_SPA[format] ?? null
export const spa_to_pulse_format = (format) => SPA_TO_PULSE[format] ?? null

export const pulse_to_spa_position = (position) => {
  if (PULSE_TO_SPA_POS[position] !== undefined) return PULSE_TO_SPA_POS[position]
  if (position >= CHANNEL_POSITION_AUX0) return SPA_AUDIO_CHANNEL_AUX0 + (position - CHANNEL_POSITION_AUX0)
  return SPA_AUDIO_CHANNEL_AUX0
}

export const spa_to_pulse_position = (position) => {
  if (SPA_TO_PULSE_POS[position] !== undefined) return SPA_TO_PULSE_POS[position]
  if (position >= SPA_AUDIO_CHANNEL_AUX0) return CHANNEL_POSITION_AUX0 + (position - SPA_AUDIO_CHANNEL_AUX0)
  return CHANNEL_POSITION_AUX0
}

export const default_spa_positions = (channels) => {
  if (channels <= 1) return [SPA_AUDIO_CHANNEL_MONO]
  if (channels === 2) return [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR]
  const base = [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR, SPA_AUDIO_CHANNEL_FC, SPA_AUDIO_CHANNEL_RL,
    SPA_AUDIO_CHANNEL_RR, SPA_AUDIO_CHANNEL_LFE, SPA_AUDIO_CHANNEL_SL, SPA_AUDIO_CHANNEL_SR]
  const out = []
  for (let index = 0; index < channels; index += 1) {
    out.push(index < base.length ? base[index] : SPA_AUDIO_CHANNEL_AUX0 + (index - base.length))
  }
  return out
}

const format_choice = (formats) => {
  if (formats.length <= 1) return id_pod(formats[0] ?? SPA_AUDIO_FORMAT_F32_LE)
  return choice_pod(SPA_CHOICE_Enum, SPA_TYPE_Id, 4, formats)
}

export const build_enum_format_pod = (info = {}) => {
  const channels = Number.isInteger(info.channels) && info.channels > 0 ? info.channels : 2
  const rate = Number.isInteger(info.rate) && info.rate > 0 ? info.rate : 48000
  const formats = Array.isArray(info.formats) && info.formats.length > 0
    ? info.formats
    : [info.format ?? SPA_AUDIO_FORMAT_F32_LE, SPA_AUDIO_FORMAT_F32_LE, SPA_AUDIO_FORMAT_S32_LE, SPA_AUDIO_FORMAT_S16_LE]
  const positions = Array.isArray(info.positions) && info.positions.length === channels
    ? info.positions
    : default_spa_positions(channels)
  const props = [
    prop(SPA_FORMAT_mediaType, id_pod(SPA_MEDIA_TYPE_audio)),
    prop(SPA_FORMAT_mediaSubtype, id_pod(SPA_MEDIA_SUBTYPE_raw)),
    prop(SPA_FORMAT_AUDIO_format, format_choice(formats)),
  ]
  if (info.choices === false) {
    props.push(prop(SPA_FORMAT_AUDIO_rate, int_pod(rate)))
    props.push(prop(SPA_FORMAT_AUDIO_channels, int_pod(channels)))
  } else {
    props.push(prop(SPA_FORMAT_AUDIO_rate, choice_pod(SPA_CHOICE_Range, SPA_TYPE_Int, 4,
      [rate, 1, Number.isInteger(info.maxRate) ? info.maxRate : 192000])))
    props.push(prop(SPA_FORMAT_AUDIO_channels, choice_pod(SPA_CHOICE_Range, SPA_TYPE_Int, 4,
      [channels, 1, Number.isInteger(info.maxChannels) ? info.maxChannels : 8])))
  }
  props.push(prop(SPA_FORMAT_AUDIO_position, array_pod(SPA_TYPE_Id, 4, positions)))
  return object_pod(SPA_TYPE_OBJECT_Format, info.paramId ?? 3, props)
}

export const build_format_pod = (info = {}) => {
  const channels = Number.isInteger(info.channels) && info.channels > 0 ? info.channels : 2
  const rate = Number.isInteger(info.rate) && info.rate > 0 ? info.rate : 48000
  const format = info.format ?? SPA_AUDIO_FORMAT_F32_LE
  const positions = Array.isArray(info.positions) && info.positions.length === channels
    ? info.positions
    : default_spa_positions(channels)
  const props = [
    prop(SPA_FORMAT_mediaType, id_pod(info.mediaType ?? SPA_MEDIA_TYPE_audio)),
    prop(SPA_FORMAT_mediaSubtype, id_pod(info.mediaSubtype ?? SPA_MEDIA_SUBTYPE_raw)),
    prop(SPA_FORMAT_AUDIO_format, id_pod(format)),
    prop(SPA_FORMAT_AUDIO_rate, int_pod(rate)),
    prop(SPA_FORMAT_AUDIO_channels, int_pod(channels)),
    prop(SPA_FORMAT_AUDIO_position, array_pod(SPA_TYPE_Id, 4, positions)),
  ]
  if (Number.isInteger(info.flags) && info.flags !== 0) props.push(prop(SPA_FORMAT_AUDIO_flags, int_pod(info.flags)))
  const normalized = { paramId: 4, ...info }
  return object_pod(SPA_TYPE_OBJECT_Format, normalized.paramId, props)
}

export const parse_audio_format = (pod) => {
  if (pod instanceof Uint8Array) {
    const parsed = parse_pod(pod)
    if (parsed instanceof Error) return parsed
    pod = parsed
  }
  if (pod instanceof Error || pod === null || pod === undefined) return new Error('spa format: invalid pod')
  if (pod.type !== SPA_TYPE_Object || pod.object_type !== SPA_TYPE_OBJECT_Format) {
    return new Error('spa format: not a format object')
  }
  const mediaType = pod_prop_value(pod, SPA_FORMAT_mediaType)
  const mediaSubtype = pod_prop_value(pod, SPA_FORMAT_mediaSubtype)
  if (mediaType !== SPA_MEDIA_TYPE_audio || mediaSubtype !== SPA_MEDIA_SUBTYPE_raw) {
    return new Error('spa format: only audio/raw is supported')
  }
  const format = pod_prop_value(pod, SPA_FORMAT_AUDIO_format) ?? SPA_AUDIO_FORMAT_UNKNOWN
  const rate = pod_prop_value(pod, SPA_FORMAT_AUDIO_rate) ?? 48000
  const positionsPod = pod_prop(pod, SPA_FORMAT_AUDIO_position)
  let positions = []
  if (positionsPod !== null && (positionsPod.type === SPA_TYPE_Array || positionsPod.type === SPA_TYPE_Choice)) {
    positions = [...positionsPod.values]
  }
  const propChannels = pod_prop_value(pod, SPA_FORMAT_AUDIO_channels)
  const channels = Number.isInteger(propChannels) && propChannels > 0
    ? propChannels
    : (positions.length > 0 ? positions.length : 2)
  const flags = pod_prop_value(pod, SPA_FORMAT_AUDIO_flags) ?? 0
  return {
    mediaType,
    mediaSubtype,
    format,
    rate: Number.isInteger(rate) && rate > 0 ? rate : 48000,
    channels,
    positions: positions.length === channels ? positions : default_spa_positions(channels),
    flags,
  }
}

export const format_info_from_pulse = (spec = {}, map = {}) => {
  const channels = spec.channels ?? 2
  const positions = Array.isArray(map.positions) && map.positions.length === channels
    ? map.positions.map(pulse_to_spa_position)
    : default_spa_positions(channels)
  return {
    format: pulse_to_spa_format(spec.format) ?? SPA_AUDIO_FORMAT_S16_LE,
    rate: spec.rate ?? 48000,
    channels,
    positions,
  }
}

export const pulse_from_spa_format = (info, base = {}) => ({
  ...base,
  format: spa_to_pulse_format(info.format) ?? base.format ?? SAMPLE_S16LE,
  rate: info.rate ?? base.rate ?? 48000,
  channels: info.channels ?? base.channels ?? 2,
})

export const build_buffers_pod = (options = {}) => {
  const stride = Number.isInteger(options.stride) && options.stride > 0 ? options.stride : 8
  const size = Number.isInteger(options.size) && options.size > 0 ? options.size : stride * 1024
  const buffers = Number.isInteger(options.buffers) && options.buffers > 0 ? options.buffers : 4
  const blocks = Number.isInteger(options.blocks) && options.blocks > 0 ? options.blocks : 1
  const dataType = Number.isInteger(options.dataType)
    ? options.dataType
    : ((1 << SPA_DATA_MemPtr) | (1 << SPA_DATA_MemFd))
  const props = [
    prop(SPA_PARAM_BUFFERS_buffers, options.fixed === true
      ? int_pod(buffers)
      : choice_pod(SPA_CHOICE_Range, SPA_TYPE_Int, 4, [buffers, 1, 64])),
    prop(SPA_PARAM_BUFFERS_blocks, int_pod(blocks)),
    prop(SPA_PARAM_BUFFERS_size, options.fixed === true
      ? int_pod(size)
      : choice_pod(SPA_CHOICE_Range, SPA_TYPE_Int, 4, [size, Math.min(16 * stride, size), Math.max(size * 8, size)])),
    prop(SPA_PARAM_BUFFERS_stride, int_pod(stride)),
    prop(SPA_PARAM_BUFFERS_dataType, choice_pod(SPA_CHOICE_Flags, SPA_TYPE_Int, 4, [dataType])),
  ]
  if (Number.isInteger(options.align) && options.align > 0) props.push(prop(SPA_PARAM_BUFFERS_align, int_pod(options.align)))
  if (Number.isInteger(options.metaType)) props.push(prop(SPA_PARAM_BUFFERS_metaType, int_pod(options.metaType)))
  return object_pod(SPA_TYPE_OBJECT_ParamBuffers, options.paramId ?? 5, props)
}

export const parse_buffers_pod = (pod) => {
  if (pod instanceof Uint8Array) {
    const parsed = parse_pod(pod)
    if (parsed instanceof Error) return parsed
    pod = parsed
  }
  if (pod instanceof Error || pod === null || pod === undefined) return new Error('spa buffers: invalid pod')
  if (pod.type !== SPA_TYPE_Object || pod.object_type !== SPA_TYPE_OBJECT_ParamBuffers) {
    return new Error('spa buffers: not a buffers object')
  }
  return {
    buffers: pod_prop_value(pod, SPA_PARAM_BUFFERS_buffers) ?? 4,
    blocks: pod_prop_value(pod, SPA_PARAM_BUFFERS_blocks) ?? 1,
    size: pod_prop_value(pod, SPA_PARAM_BUFFERS_size) ?? 4096,
    stride: pod_prop_value(pod, SPA_PARAM_BUFFERS_stride) ?? 8,
    align: pod_prop_value(pod, SPA_PARAM_BUFFERS_align) ?? 0,
    dataType: pod_prop_value(pod, SPA_PARAM_BUFFERS_dataType) ?? 0,
    metaType: pod_prop_value(pod, SPA_PARAM_BUFFERS_metaType) ?? 0,
  }
}

export const build_props_pod = (props = {}) => {
  const entries = []
  if (Number.isFinite(props.volume)) entries.push(prop(SPA_PROP_volume, float_pod(props.volume)))
  if (typeof props.mute === 'boolean') entries.push(prop(SPA_PROP_mute, bool_pod(props.mute)))
  if (Array.isArray(props.channelVolumes)) {
    entries.push(prop(SPA_PROP_channelVolumes, array_pod(SPA_TYPE_Float, 4, props.channelVolumes)))
  }
  if (Array.isArray(props.channelMap)) {
    entries.push(prop(SPA_PROP_channelMap, array_pod(SPA_TYPE_Id, 4, props.channelMap)))
  }
  if (typeof props.softMute === 'boolean') entries.push(prop(SPA_PROP_softMute, bool_pod(props.softMute)))
  if (Array.isArray(props.softVolumes)) {
    entries.push(prop(SPA_PROP_softVolumes, array_pod(SPA_TYPE_Float, 4, props.softVolumes)))
  }
  if (typeof props.monitorMute === 'boolean') entries.push(prop(SPA_PROP_monitorMute, bool_pod(props.monitorMute)))
  if (Array.isArray(props.monitorVolumes)) {
    entries.push(prop(SPA_PROP_monitorVolumes, array_pod(SPA_TYPE_Float, 4, props.monitorVolumes)))
  }
  return object_pod(SPA_TYPE_OBJECT_Props, props.paramId ?? 2, entries)
}

export const parse_props_pod = (pod) => {
  if (pod instanceof Uint8Array) {
    const parsed = parse_pod(pod)
    if (parsed instanceof Error) return parsed
    pod = parsed
  }
  if (pod instanceof Error || pod === null || pod === undefined) return new Error('spa props: invalid pod')
  if (pod.type !== SPA_TYPE_Object || pod.object_type !== SPA_TYPE_OBJECT_Props) {
    return new Error('spa props: not a props object')
  }
  const out = {}
  const volume = pod_prop_value(pod, SPA_PROP_volume)
  if (typeof volume === 'number') out.volume = volume
  const mute = pod_prop_value(pod, SPA_PROP_mute)
  if (typeof mute === 'boolean') out.mute = mute
  const volumes = pod_prop_value(pod, SPA_PROP_channelVolumes)
  if (Array.isArray(volumes)) out.channelVolumes = volumes
  const map = pod_prop_value(pod, SPA_PROP_channelMap)
  if (Array.isArray(map)) out.channelMap = map
  return out
}

export const build_prop_info_pods = (paramId = SPA_PARAM_PropInfo) => [
  object_pod(SPA_TYPE_OBJECT_PropInfo, paramId, [
    prop(SPA_PROP_INFO_id, id_pod(SPA_PROP_volume)),
    prop(SPA_PROP_INFO_name, string_pod('volume')),
    prop(SPA_PROP_INFO_type, choice_pod(SPA_CHOICE_Range, SPA_TYPE_Float, 4, [1.0, 0.0, 10.0])),
    prop(SPA_PROP_INFO_description, string_pod('Volume')),
  ]),
  object_pod(SPA_TYPE_OBJECT_PropInfo, paramId, [
    prop(SPA_PROP_INFO_id, id_pod(SPA_PROP_mute)),
    prop(SPA_PROP_INFO_name, string_pod('mute')),
    prop(SPA_PROP_INFO_type, choice_pod(SPA_CHOICE_Enum, SPA_TYPE_Bool, 4, [0, 0, 1])),
    prop(SPA_PROP_INFO_description, string_pod('Mute')),
  ]),
]

export const build_io_pod = (paramId = SPA_PARAM_IO, io_id = 1, size = 8) =>
  object_pod(SPA_TYPE_OBJECT_ParamIO, paramId, [
    prop(SPA_PARAM_IO_id, id_pod(io_id)),
    prop(SPA_PARAM_IO_size, int_pod(size)),
  ])

export const build_meta_pod = (paramId = SPA_PARAM_Meta, meta_type = 7, size = 8) =>
  object_pod(SPA_TYPE_OBJECT_ParamMeta, paramId, [
    prop(SPA_PARAM_META_type, id_pod(meta_type)),
    prop(SPA_PARAM_META_size, int_pod(size)),
  ])

export const build_command_pod = (command_id) => object_pod(SPA_TYPE_COMMAND_Node, command_id, [])

export const parse_command_pod = (pod) => {
  if (pod instanceof Uint8Array) {
    const parsed = parse_pod(pod)
    if (parsed instanceof Error) return parsed
    pod = parsed
  }
  if (pod instanceof Error || pod === null || pod === undefined) return new Error('spa command: invalid pod')
  if (pod.type !== SPA_TYPE_Object || pod.object_type !== SPA_TYPE_COMMAND_Node) {
    return new Error('spa command: not a node command')
  }
  return pod.object_id
}

export { is_none_pod }
