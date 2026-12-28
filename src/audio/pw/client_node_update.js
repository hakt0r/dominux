import {
  AUDIO_FORMAT_NAMES,
  CHANNEL_NAMES,
  PW_CLIENT_NODE_UPDATE_PARAMS,
  PW_KEY_AUDIO_CHANNELS,
  PW_KEY_AUDIO_FORMAT,
  PW_KEY_AUDIO_RATE,
  PW_KEY_MEDIA_CLASS,
  PW_KEY_NODE_DESCRIPTION,
  PW_KEY_NODE_NAME,
  PW_KEY_NODE_NICK,
  PW_NODE_CHANGE_MASK_ALL,
  SPA_AUDIO_FORMAT_F32_LE,
  SPA_PARAM_EnumFormat,
  SPA_PARAM_Format,
  SPA_PARAM_INFO_READ,
  SPA_TYPE_None,
  SPA_TYPE_Struct,
} from './constants.js'
import { arg_int, arg_string, arg_value } from './args.js'
import { parse_pod, pod_bytes } from './pod.js'
import { broadcast_node_info, broadcast_port_info } from './registry.js'
import { default_spa_positions, parse_audio_format } from './spa_format.js'
import { channel_name, default_engine_node_pods } from './objects.js'
const reverse_names = Object.fromEntries(Object.entries(CHANNEL_NAMES).map(([id, name]) => [name, Number(id)]))
const format_by_name = Object.fromEntries(Object.entries(AUDIO_FORMAT_NAMES).map(([id, name]) => [name, Number(id)]))
const parse_positions = (props, channels) => {
  const names = String(props['audio.position'] ?? '').split(',').map((entry) => entry.trim()).filter((entry) =>
    entry !== ''
  )
  if (names.length === channels) {
    const mapped = names.map((name) => reverse_names[name])
    if (mapped.every((value) => Number.isInteger(value))) return mapped
  }
  return default_spa_positions(channels)
}
const parse_channels = (props) => {
  const explicit = Number.parseInt(String(props[PW_KEY_AUDIO_CHANNELS] ?? ''), 10)
  if (Number.isInteger(explicit) && explicit > 0 && explicit <= 8) return explicit
  const positions = String(props['audio.position'] ?? '').split(',').filter((entry) => entry.trim() !== '')
  return positions.length > 0 && positions.length <= 8 ? positions.length : 2
}
const parse_rate = (props, fallback = 48000) => {
  const value = Number.parseInt(String(props[PW_KEY_AUDIO_RATE] ?? ''), 10)
  return Number.isInteger(value) && value >= 8000 && value <= 192000 ? value : fallback
}
const parse_format = (props) => {
  const value = format_by_name[String(props[PW_KEY_AUDIO_FORMAT] ?? '').toUpperCase()]
  return Number.isInteger(value) ? value : SPA_AUDIO_FORMAT_F32_LE
}
export const stream_direction = (props) => {
  const klass = String(props[PW_KEY_MEDIA_CLASS] ?? '')
  return klass.startsWith('Stream/Input') || klass.startsWith('Audio/Source') ? 'input' : 'output'
}
export const normalize_props = (props, session, direction) => {
  const channels = parse_channels(props)
  const positions = parse_positions(props, channels)
  const rate = parse_rate(props)
  const format = parse_format(props)
  const name = String(props[PW_KEY_NODE_NAME] ?? props['application.name'] ?? `stream-${session.client.id}`)
  const normalized = {
    ...props,
    [PW_KEY_MEDIA_CLASS]: props[PW_KEY_MEDIA_CLASS] ??
      (direction === 'output' ? 'Stream/Output/Audio' : 'Stream/Input/Audio'),
    [PW_KEY_NODE_NAME]: name,
    [PW_KEY_NODE_NICK]: String(props[PW_KEY_NODE_NICK] ?? name),
    [PW_KEY_NODE_DESCRIPTION]: String(props[PW_KEY_NODE_DESCRIPTION] ?? props['media.name'] ?? name),
    [PW_KEY_AUDIO_CHANNELS]: String(channels),
    [PW_KEY_AUDIO_RATE]: String(rate),
    [PW_KEY_AUDIO_FORMAT]: AUDIO_FORMAT_NAMES[format] ?? 'F32LE',
    'audio.position': positions.map(channel_name).join(','),
    'node.stream': 'true',
    'node.virtual': 'true',
    'client.id': String(session.client.id),
  }
  return { props: normalized, channels, positions, rate, format }
}
export const port_specs = (direction, channels, positions) => {
  const port_direction = direction === 'output' ? 1 : 0
  const prefix = direction === 'output' ? 'output' : 'input'
  const specs = []
  for (let index = 0; index < channels; index += 1) {
    const channel = channel_name(positions[index], index)
    specs.push({
      direction: port_direction,
      portId: index,
      name: `${prefix}_${channel}`,
      channel,
      index,
      monitor: false,
    })
  }
  return specs
}
const merge_stored_params = (record, podList) => {
  for (const pod of podList) {
    if (pod === null || pod === undefined || pod.type === SPA_TYPE_None) continue
    const id = Number.isInteger(pod.object_id) ? pod.object_id : null
    if (id === null) continue
    const list = record.params_by_id.get(id) ?? []
    list.push(pod_bytes(pod))
    record.params_by_id.set(id, list)
  }
  if (record.params_by_id.size > 0 && record.node.used_default_params) {
    record.node.params = [...record.params_by_id.keys()].map((id) => ({ id, flags: SPA_PARAM_INFO_READ }))
    record.node.used_default_params = false
  }
}
export const client_node_param_pods = (clientNode, id) => {
  const stored = clientNode.params_by_id.get(id)
  if (stored !== undefined && stored.length > 0) return stored.map((bytes) => bytes.slice())
  return default_engine_node_pods(clientNode.node, id)
}
const read_props_and_params = (children, start, dictCount) => {
  let at = start
  const props = {}
  for (let index = 0; index < dictCount && at + 1 < children.length; index += 1) {
    const key = arg_string(children[at])
    const value = arg_value(children[at + 1], '')
    if (key !== null) props[key] = value === null ? '' : String(value)
    at += 2
  }
  const params = []
  if (at < children.length) {
    const paramCount = arg_int(children[at], 0)
    at += 1
    for (let index = 0; index < paramCount && at + 1 < children.length; index += 1) {
      params.push({ id: arg_int(children[at], 0), flags: arg_int(children[at + 1], 0) })
      at += 2
    }
  }
  return { props, params }
}
const parse_info_children = (pod) => {
  if (pod === null || pod === undefined || pod.type !== SPA_TYPE_Struct) return null
  const children = pod.children ?? []
  if (children.length < 5) return null
  return {
    maxInput: arg_int(children[0], 0),
    maxOutput: arg_int(children[1], 0),
    changeMask: arg_value(children[2], 0),
    flags: arg_value(children[3], 0),
    ...read_props_and_params(children, 5, arg_int(children[4], 0)),
  }
}
export const apply_client_update = async (server, clientNode, args) => {
  const changeMask = arg_int(args[0], 0)
  const nParams = Math.max(0, arg_int(args[1], 0))
  const pods = nParams > 0 ? args.slice(2, 2 + nParams) : []
  const infoPod = args[2 + nParams] ?? null
  if ((changeMask & PW_CLIENT_NODE_UPDATE_PARAMS) !== 0) merge_stored_params(clientNode, pods)
  const info = parse_info_children(infoPod)
  if (info !== null) {
    if (info.props !== undefined) Object.assign(clientNode.node.props, info.props)
    if (Number.isInteger(info.maxInput)) clientNode.node.max_input_ports = info.maxInput
    if (Number.isInteger(info.maxOutput)) clientNode.node.max_output_ports = info.maxOutput
    if (Array.isArray(info.params) && info.params.length > 0) clientNode.node.params = info.params
  }
  for (const id of [SPA_PARAM_Format, SPA_PARAM_EnumFormat]) {
    const list = clientNode.params_by_id.get(id)
    if (list === undefined || list.length === 0) continue
    const parsed = parse_pod(list[0])
    if (parsed instanceof Error) continue
    const format = parse_audio_format(parsed)
    if (!(format instanceof Error)) {
      clientNode.node.format = format.format
      clientNode.node.channels = format.channels
      clientNode.node.rate = format.rate
      clientNode.node.positions = format.positions
    }
  }
  clientNode.node.change_mask = PW_NODE_CHANGE_MASK_ALL
  broadcast_node_info(server, clientNode.node)
  return null
}
const parse_port_info = (pod) => {
  if (pod === null || pod === undefined || pod.type !== SPA_TYPE_Struct) return null
  const children = pod.children ?? []
  if (children.length < 4) return null
  return {
    changeMask: arg_value(children[0], 0),
    flags: arg_value(children[1], 0),
    ...read_props_and_params(children, 3, arg_int(children[2], 0)),
  }
}
export const apply_port_update = (server, clientNode, args) => {
  const direction = arg_int(args[0], 0)
  const portId = arg_int(args[1], 0)
  const nParams = Math.max(0, arg_int(args[3], 0))
  const pods = nParams > 0 ? args.slice(4, 4 + nParams) : []
  const info = parse_port_info(args[4 + nParams] ?? null)
  const port = clientNode.node.ports.find((entry) => entry.direction === direction && entry.portId === portId) ?? null
  if (port === null) return null
  if (info !== null) {
    Object.assign(port.props, info.props)
    if (Array.isArray(info.params) && info.params.length > 0) port.params = info.params
  }
  const stored = pods.filter((pod) => pod !== null && pod !== undefined && pod.type !== SPA_TYPE_None)
    .map((pod) => pod_bytes(pod))
  if (stored.length > 0) {
    port.client_params = stored
    port.param_pods = (id) =>
      stored.filter((bytes) => {
        const parsed = parse_pod(bytes)
        return !(parsed instanceof Error) && parsed.object_id === id
      })
  }
  port.change_mask = 0x3
  broadcast_port_info(server, port)
  return null
}
