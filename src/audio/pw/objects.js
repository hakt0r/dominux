// objects — PipeWire node/port records, params and engine endpoint projection.

import {
  CHANNEL_NAMES,
  PW_ID_ANY,
  PW_NODE_CHANGE_MASK_ALL,
  PW_NODE_STATE_IDLE,
  PW_NODE_STATE_RUNNING,
  PW_NODE_STATE_SUSPENDED,
  PW_PORT_CHANGE_MASK_ALL,
  SPA_AUDIO_FORMAT_F32P,
  SPA_AUDIO_FORMAT_F32_LE,
  SPA_AUDIO_FORMAT_S16_LE,
  SPA_AUDIO_FORMAT_S32_LE,
  SPA_MEDIA_TYPE_audio,
  SPA_PARAM_Buffers,
  SPA_PARAM_EnumFormat,
  SPA_PARAM_Format,
  SPA_PARAM_INFO_READ,
  SPA_PARAM_INFO_READWRITE,
  SPA_PARAM_PropInfo,
  SPA_PARAM_Props,
  SPA_TYPE_OBJECT_Format,
  SPA_TYPE_Object,
} from './constants.js'
import {
  build_buffers_pod,
  build_enum_format_pod,
  build_format_pod,
  build_prop_info_pods,
  build_props_pod,
  format_info_from_pulse,
  pulse_to_spa_position,
} from './spa_format.js'
import { id_pod, object_pod, parse_pod, pod_first_value, pod_prop, prop } from './pod.js'

export const ENGINE_PORT_FRAMES = 1024
export const ENGINE_PORT_STRIDE = 4

const engine_state = (pulse_state) => {
  if (pulse_state === 0) return PW_NODE_STATE_RUNNING
  if (pulse_state === 1) return PW_NODE_STATE_IDLE
  return PW_NODE_STATE_SUSPENDED
}

const average = (values) => {
  if (!Array.isArray(values) || values.length === 0) return 1
  const total = values.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 1), 0)
  return total / values.length
}

const channel_name = (position, index) => CHANNEL_NAMES[position] ?? `AUX${index}`

const endpoint_positions = (endpoint) => {
  const channels = endpoint?.sample_spec?.channels ?? 2
  const pulse_positions = Array.isArray(endpoint?.channel_map?.positions) &&
    endpoint.channel_map.positions.length === channels
    ? endpoint.channel_map.positions
    : [1, 2].slice(0, channels)
  return pulse_positions.map(pulse_to_spa_position)
}

export const engine_node_params = () => [
  { id: SPA_PARAM_PropInfo, flags: SPA_PARAM_INFO_READ },
  { id: SPA_PARAM_Props, flags: SPA_PARAM_INFO_READWRITE },
  { id: SPA_PARAM_EnumFormat, flags: SPA_PARAM_INFO_READ },
  { id: SPA_PARAM_Format, flags: SPA_PARAM_INFO_READ },
]

export const engine_port_params = () => [
  { id: SPA_PARAM_EnumFormat, flags: SPA_PARAM_INFO_READ },
  { id: SPA_PARAM_Format, flags: SPA_PARAM_INFO_READ },
  { id: SPA_PARAM_Buffers, flags: SPA_PARAM_INFO_READ },
]

const dsp_format_pod = (paramId) => object_pod(SPA_TYPE_OBJECT_Format, paramId, [
  prop(1, id_pod(SPA_MEDIA_TYPE_audio)),
  prop(2, id_pod(2)),
  prop(0x10001, id_pod(SPA_AUDIO_FORMAT_F32P)),
])

export const parse_port_format = (podOrBytes) => {
  const pod = podOrBytes instanceof Uint8Array ? parse_pod(podOrBytes) : podOrBytes
  if (pod instanceof Error || pod === null || pod === undefined) return new Error('pw objects: invalid format')
  if (pod.type !== SPA_TYPE_Object || pod.object_type !== SPA_TYPE_OBJECT_Format) {
    return new Error('pw objects: not a format pod')
  }
  const mediaType = pod_first_value(pod_prop(pod, 1))
  const mediaSubtype = pod_first_value(pod_prop(pod, 2))
  const format = pod_first_value(pod_prop(pod, 0x10001))
  const rate = pod_first_value(pod_prop(pod, 0x10003)) ?? 48000
  const channels = pod_first_value(pod_prop(pod, 0x10004)) ?? 1
  const positionPod = pod_prop(pod, 0x10005)
  const positions = positionPod?.values ? [...positionPod.values] : []
  return { mediaType, mediaSubtype, format, rate, channels, positions, pod }
}

export const default_engine_node_pods = (node, id) => {
  const endpoint = node.endpoint
  const channels = endpoint?.sample_spec?.channels ?? 2
  const positions = endpoint_positions(endpoint)
  const rate = endpoint?.sample_spec?.rate ?? 48000
  const format = node.format ?? SPA_AUDIO_FORMAT_F32_LE
  if (id === SPA_PARAM_PropInfo) return build_prop_info_pods(SPA_PARAM_PropInfo)
  if (id === SPA_PARAM_Props) {
    const volumes = Array.isArray(endpoint?.volume) && endpoint.volume.length === channels
      ? endpoint.volume
      : Array.from({ length: channels }, () => 1)
    return [build_props_pod({
      paramId: SPA_PARAM_Props,
      volume: average(volumes),
      mute: endpoint?.mute === true,
      channelVolumes: volumes.map((value) => Number(value)),
      channelMap: positions,
    })]
  }
  if (id === SPA_PARAM_EnumFormat) {
    return [build_enum_format_pod({
      paramId: SPA_PARAM_EnumFormat,
      format,
      formats: [SPA_AUDIO_FORMAT_F32_LE, SPA_AUDIO_FORMAT_S32_LE, SPA_AUDIO_FORMAT_S16_LE],
      rate,
      channels,
      positions,
      maxChannels: 8,
    })]
  }
  if (id === SPA_PARAM_Format) {
    return [build_format_pod({ paramId: SPA_PARAM_Format, format, rate, channels, positions })]
  }
  return []
}

export const engine_port_pods = (port, id) => {
  if (id === SPA_PARAM_EnumFormat) return [dsp_format_pod(SPA_PARAM_EnumFormat)]
  if (id === SPA_PARAM_Format) return [dsp_format_pod(SPA_PARAM_Format)]
  if (id === SPA_PARAM_Buffers) {
    return [build_buffers_pod({
      paramId: SPA_PARAM_Buffers,
      buffers: 4,
      blocks: 1,
      size: ENGINE_PORT_FRAMES * ENGINE_PORT_STRIDE,
      stride: ENGINE_PORT_STRIDE,
      dataType: (1 << 1) | (1 << 2),
      fixed: false,
    })]
  }
  return []
}

export const enumerate_record_pods = (record, id, start = 0, num = 0xffffffff) => {
  if (!Number.isInteger(start) || start < 0) return []
  const limit = Number.isInteger(num) && num > 0 ? num : 0xffffffff
  const advertised = Array.isArray(record.params) ? record.params : []
  const requested = id === PW_ID_ANY
    ? advertised.map((entry) => entry.id)
    : (advertised.some((entry) => entry.id === id) ? [id] : [])
  const results = []
  for (const paramId of requested) {
    const pods = record.param_pods ? record.param_pods(paramId) : []
    if (!Array.isArray(pods)) continue
    for (let index = start; index < pods.length && results.length < limit; index += 1) {
      results.push({ id: paramId, index, next: index + 1, param: pods[index] })
    }
    if (results.length >= limit) break
  }
  return results
}

export const engine_node_record = (endpoint, kind = 'sink') => {
  const channels = endpoint?.sample_spec?.channels ?? 2
  const positions = endpoint_positions(endpoint)
  const sink = kind === 'sink'
  const props = {
    'media.class': sink ? 'Audio/Sink' : 'Audio/Source',
    'node.name': endpoint.name,
    'node.description': endpoint.description ?? endpoint.name,
    'node.nick': endpoint.description ?? endpoint.name,
    'node.driver': sink ? 'true' : 'false',
    'priority.session': '1000',
    'priority.driver': sink ? '1000' : '0',
    'audio.channels': String(channels),
    'audio.rate': String(endpoint?.sample_spec?.rate ?? 48000),
    'audio.position': positions.map((position, index) => channel_name(position, index)).join(','),
    'port.group': 'stream.0',
    'node.virtual': 'true',
  }
  const node = {
    kind: 'engine',
    endpoint,
    endpoint_kind: kind,
    props,
    params: engine_node_params(),
    ports: [],
    max_input_ports: 64,
    max_output_ports: 64,
    n_input_ports: 0,
    n_output_ports: 0,
    state: engine_state(endpoint?.state),
    change_mask: PW_NODE_CHANGE_MASK_ALL,
    format: SPA_AUDIO_FORMAT_F32_LE,
    channels,
    positions,
    param_pods: (id) => default_engine_node_pods(node, id),
    enumerate_params(id, start, num) {
      return enumerate_record_pods(this, id, start, num)
    },
  }
  const port_specs = []
  const add_ports = (direction, prefix, monitor) => {
    for (let index = 0; index < channels; index += 1) {
      const channel = channel_name(positions[index], index)
      port_specs.push({ direction, portId: index, name: `${prefix}_${channel}`, channel, index, monitor })
    }
  }
  if (sink) {
    add_ports(0, 'playback', false)
    add_ports(1, 'monitor', true)
  } else {
    add_ports(1, 'capture', false)
  }
  node.port_specs = port_specs
  return node
}

export const engine_port_record = (node, spec) => {
  const props = {
    'node.id': String(node.id),
    'port.id': String(spec.portId),
    'port.name': spec.name,
    'port.alias': `${node.props['node.name']}:${spec.name}`,
    'port.direction': spec.direction === 0 ? 'in' : 'out',
    'port.group': 'stream.0',
    'audio.channel': spec.channel,
    'format.dsp': '32 bit float mono audio',
    'object.path': `${node.props['node.name']}:${spec.name}`,
  }
  if (spec.monitor) props['port.monitor'] = 'true'
  const port = {
    kind: 'engine',
    nodeId: node.id,
    node,
    direction: spec.direction,
    portId: spec.portId,
    name: spec.name,
    channel: spec.channel,
    channelIndex: spec.index,
    monitor: spec.monitor === true,
    props,
    params: engine_port_params(),
    change_mask: PW_PORT_CHANGE_MASK_ALL,
    param_pods: (id) => engine_port_pods(port, id),
    enumerate_params(id, start, num) {
      return enumerate_record_pods(this, id, start, num)
    },
  }
  return port
}

export const format_for_endpoint = (endpoint) =>
  format_info_from_pulse(endpoint?.sample_spec ?? {}, endpoint?.channel_map ?? {})
