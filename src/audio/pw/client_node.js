// client_node — PipeWire client-node/client-stream nodes, ports and transport.

import {
  AUDIO_FORMAT_NAMES,
  CHANNEL_NAMES,
  PW_CLIENT_NODE_EVENT_ADD_PORT,
  PW_CLIENT_NODE_EVENT_PORT_SET_IO,
  PW_CLIENT_NODE_EVENT_PORT_USE_BUFFERS,
  PW_CLIENT_NODE_EVENT_SET_ACTIVATION,
  PW_CLIENT_NODE_EVENT_SET_IO,
  PW_CLIENT_NODE_EVENT_TRANSPORT,
  PW_CLIENT_NODE_METHOD_EVENT,
  PW_CLIENT_NODE_METHOD_GET_NODE,
  PW_CLIENT_NODE_METHOD_PORT_BUFFERS,
  PW_CLIENT_NODE_METHOD_PORT_UPDATE,
  PW_CLIENT_NODE_METHOD_SET_ACTIVE,
  PW_CLIENT_NODE_METHOD_UPDATE,
  PW_CLIENT_NODE_UPDATE_PARAMS,
  PW_CORE_EVENT_ADD_MEM,
  PW_CORE_EVENT_BOUND_ID,
  PW_CORE_EVENT_BOUND_PROPS,
  PW_KEY_AUDIO_CHANNELS,
  PW_KEY_AUDIO_FORMAT,
  PW_KEY_AUDIO_RATE,
  PW_KEY_MEDIA_CLASS,
  PW_KEY_NODE_DESCRIPTION,
  PW_KEY_NODE_NAME,
  PW_KEY_NODE_NICK,
  PW_NODE_CHANGE_MASK_ALL,
  PW_NODE_CHANGE_MASK_STATE,
  PW_NODE_STATE_IDLE,
  PW_NODE_STATE_RUNNING,
  PW_PERM_ALL,
  PW_TYPE_INTERFACE_ClientNode,
  SPA_AUDIO_FORMAT_F32_LE,
  SPA_DATA_FLAG_READWRITE,
  SPA_DATA_MemFd,
  SPA_IO_Clock,
  SPA_IO_Position,
  SPA_PARAM_EnumFormat,
  SPA_PARAM_Format,
  SPA_PARAM_INFO_READ,
  SPA_TYPE_None,
  SPA_TYPE_Struct,
} from './constants.js'
import {
  encode_add_mem_event,
  encode_bound_id_event,
  encode_bound_props_event,
} from './info.js'
import { arg_bool, arg_int, arg_string, arg_value, send_core_error } from './args.js'
import {
  dict_pod,
  fd_pod,
  id_pod,
  int_pod,
  parse_pod,
  pod_bytes,
  struct_pod,
} from './pod.js'
import {
  add_resource,
  broadcast_node_info,
  broadcast_port_info,
  register_node,
  unregister_global,
} from './server.js'
import { autoconnect_node } from './policy.js'
import { create_pw_notify } from './mem.js'
import { default_spa_positions, parse_audio_format, pulse_from_spa_format, spa_to_pulse_format } from './spa_format.js'
import { default_engine_node_pods, engine_node_params, enumerate_record_pods } from './objects.js'
import { SAMPLE_S16LE } from '../pulse/constants.js'

const the_error = (error) => error
const PERIOD_FRAMES = 1024
const BUFFER_COUNT = 4
const ACTIVATION_SIZE = 4096
const CLOCK_SIZE = 160
const POSITION_SIZE = 1688
const POSITION_OFFSET = CLOCK_SIZE
const IO_OFFSET = CLOCK_SIZE + POSITION_SIZE
const IO_SIZE = 128

const position_name = (position, index) => CHANNEL_NAMES[position] ?? `AUX${index}`
const reverse_names = Object.fromEntries(Object.entries(CHANNEL_NAMES).map(([id, name]) => [name, Number(id)]))
const format_by_name = Object.fromEntries(Object.entries(AUDIO_FORMAT_NAMES).map(([id, name]) => [name, Number(id)]))

const parse_positions = (props, channels) => {
  const names = String(props['audio.position'] ?? '').split(',').map((entry) => entry.trim()).filter((entry) => entry !== '')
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

const stream_direction = (props) => {
  const klass = String(props[PW_KEY_MEDIA_CLASS] ?? '')
  return klass.startsWith('Stream/Input') || klass.startsWith('Audio/Source') ? 'input' : 'output'
}

const normalize_props = (props, session, direction) => {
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
    'audio.position': positions.map(position_name).join(','),
    'node.stream': 'true',
    'node.virtual': 'true',
    'client.id': String(session.client.id),
  }
  return { props: normalized, channels, positions, rate, format }
}

const port_specs = (direction, channels, positions) => {
  const port_direction = direction === 'output' ? 1 : 0
  const prefix = direction === 'output' ? 'output' : 'input'
  const specs = []
  for (let index = 0; index < channels; index += 1) {
    const channel = position_name(positions[index], index)
    specs.push({ direction: port_direction, portId: index, name: `${prefix}_${channel}`, channel, index, monitor: false })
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

const client_node_param_pods = (clientNode, id) => {
  const stored = clientNode.params_by_id.get(id)
  if (stored !== undefined && stored.length > 0) return stored.map((bytes) => bytes.slice())
  return default_engine_node_pods(clientNode.node, id)
}

const parse_info_children = (pod) => {
  if (pod === null || pod === undefined || pod.type !== SPA_TYPE_Struct) return null
  const children = pod.children ?? []
  if (children.length < 5) return null
  const maxInput = arg_int(children[0], 0)
  const maxOutput = arg_int(children[1], 0)
  const changeMask = arg_value(children[2], 0)
  const flags = arg_value(children[3], 0)
  const dictCount = arg_int(children[4], 0)
  let at = 5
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
  return { maxInput, maxOutput, changeMask, flags, props, params }
}

const apply_client_update = async (server, clientNode, args) => {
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
  const changeMask = arg_value(children[0], 0)
  const flags = arg_value(children[1], 0)
  const dictCount = arg_int(children[2], 0)
  let at = 3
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
  return { changeMask, flags, props, params }
}

const apply_port_update = (server, clientNode, args) => {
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
  const stored = []
  for (const pod of pods) {
    if (pod === null || pod === undefined || pod.type === SPA_TYPE_None) continue
    stored.push(pod_bytes(pod))
  }
  if (stored.length > 0) {
    port.client_params = stored
    port.param_pods = (id) => stored.filter((bytes) => {
      const parsed = parse_pod(bytes)
      return !(parsed instanceof Error) && parsed.object_id === id
    })
  }
  port.change_mask = 0x3
  broadcast_port_info(server, port)
  return null
}

const encode_node_event = (session, resource, event, args, fds = []) => {
  session.send(resource.id, event, struct_pod(args), fds)
}

const bind_client_resource = (server, session, clientNode, newId, version) => {
  const resource = add_resource(session, newId, PW_TYPE_INTERFACE_ClientNode, null, clientNode, version, PW_PERM_ALL)
  resource.kind = 'client-node'
  resource.node = clientNode.node
  clientNode.resource = resource
  const props = clientNode.node.props ?? {}
  if (session.coreVersion >= 4) {
    session.send(0, PW_CORE_EVENT_BOUND_PROPS, encode_bound_props_event(newId, clientNode.node.id, props))
  } else {
    session.send(0, PW_CORE_EVENT_BOUND_ID, encode_bound_id_event(newId, clientNode.node.id))
  }
  return resource
}

const send_add_port = (session, resource, port) => {
  const props = {
    'port.name': port.name,
    'port.id': String(port.portId),
    'audio.channel': port.channel,
    'port.direction': port.direction === 0 ? 'in' : 'out',
    'format.dsp': '32 bit float mono audio',
  }
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_ADD_PORT, [
    int_pod(port.direction), id_pod(port.portId), dict_pod(props),
  ])
}

const send_add_mem = (session, memId, mem) =>
  session.send(0, PW_CORE_EVENT_ADD_MEM,
    encode_add_mem_event(memId, SPA_DATA_MemFd, 0, SPA_DATA_FLAG_READWRITE), [mem.fd])

const allocate_memory = async (server, size, name) => {
  const mem = await Promise.resolve().then(() => server.memory.create(size, name)).catch(the_error)
  if (mem instanceof Error) return mem
  const memId = server.next_mem_id
  server.next_mem_id += 1
  return { memId, mem }
}

const send_set_io = (session, resource, id, memId, offset, size) => {
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_SET_IO, [
    id_pod(id), int_pod(memId), int_pod(offset), int_pod(size),
  ])
}

const send_port_use_buffers = (session, resource, port, memId, buffers) => {
  const entries = buffers.map((entry) => struct_pod([
    int_pod(memId), int_pod(entry.offset), int_pod(entry.size),
    int_pod(1), int_pod(SPA_DATA_MemFd), int_pod(SPA_DATA_FLAG_READWRITE),
    int_pod(-1), int_pod(entry.size), int_pod(4),
  ]))
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_PORT_USE_BUFFERS, [
    int_pod(port.direction), id_pod(port.portId), id_pod(0), int_pod(0),
    int_pod(buffers.length), ...entries,
  ])
}

const send_port_set_io = (session, resource, port, memId, offset, size) => {
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_PORT_SET_IO, [
    int_pod(port.direction), id_pod(port.portId), id_pod(0), id_pod(1),
    int_pod(memId), int_pod(offset), int_pod(size),
  ])
}

const setup_transport = async (server, session, clientNode) => {
  const activation = await allocate_memory(server, ACTIVATION_SIZE, 'dominux-pw-activation')
  if (activation instanceof Error) return null
  const dataSize = Math.max(ACTIVATION_SIZE * 2,
    clientNode.node.ports.length * BUFFER_COUNT * PERIOD_FRAMES * 4)
  const data = await allocate_memory(server, dataSize, 'dominux-pw-buffers')
  if (data instanceof Error) {
    await Promise.resolve().then(() => server.memory.close(activation.mem)).catch(the_error)
    return null
  }
  send_add_mem(session, activation.memId, activation.mem)
  send_add_mem(session, data.memId, data.mem)
  const notifyRead = await create_pw_notify({
    shim: server.options?.shim ?? server.service?.transport?.shim,
    path: server.runtime_path,
    counter: clientNode.node.id * 2,
  }).catch(the_error)
  const notifyWrite = await create_pw_notify({
    shim: server.options?.shim ?? server.service?.transport?.shim,
    path: server.runtime_path,
    counter: clientNode.node.id * 2 + 1,
  }).catch(the_error)
  if (notifyRead instanceof Error || notifyWrite instanceof Error) {
    await Promise.resolve().then(() => server.memory.close(activation.mem)).catch(the_error)
    await Promise.resolve().then(() => server.memory.close(data.mem)).catch(the_error)
    return null
  }
  clientNode.memory = { activation, data }
  clientNode.notify = { read: notifyRead, write: notifyWrite }
  const resource = clientNode.resource
  const nodeId = clientNode.node.id
  let ioOffset = IO_OFFSET
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_TRANSPORT, [
    fd_pod(0), fd_pod(1), int_pod(activation.memId), int_pod(0), int_pod(ACTIVATION_SIZE),
  ], [notifyWrite.fd, notifyRead.fd])
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_SET_ACTIVATION, [
    int_pod(nodeId), fd_pod(0), int_pod(activation.memId), int_pod(0), int_pod(ACTIVATION_SIZE),
  ], [notifyWrite.fd])
  send_set_io(session, resource, SPA_IO_Clock, activation.memId, 0, CLOCK_SIZE)
  send_set_io(session, resource, SPA_IO_Position, activation.memId, POSITION_OFFSET, POSITION_SIZE)
  let bufferOffset = 0
  for (const port of clientNode.node.ports) {
    const slot = PERIOD_FRAMES * 4
    const buffers = []
    for (let index = 0; index < BUFFER_COUNT; index += 1) {
      buffers.push({ offset: bufferOffset, size: slot })
      bufferOffset += slot
    }
    send_port_use_buffers(session, resource, port, data.memId, buffers)
    send_port_set_io(session, resource, port, activation.memId, ioOffset, IO_SIZE)
    ioOffset += IO_SIZE
  }
  return clientNode.memory
}

const create_engine_stream = async (server, clientNode, session) => {
  const engine = server.engine ?? null
  if (engine === null || engine === undefined || typeof engine.stream_create !== 'function') return null
  const pulseFormat = spa_to_pulse_format(clientNode.node.format) ?? SAMPLE_S16LE
  const format = pulse_from_spa_format({
    format: clientNode.node.format,
    rate: clientNode.node.rate,
    channels: clientNode.node.channels,
  }, { format: pulseFormat })
  const request = {
    direction: clientNode.direction === 'output' ? 'playback' : 'record',
    format: format.format,
    channels: format.channels,
    rate: format.rate,
    ring_frames: PERIOD_FRAMES,
    name: clientNode.node.props[PW_KEY_NODE_NAME],
    description: clientNode.node.props[PW_KEY_NODE_DESCRIPTION],
    media: clientNode.node.props['media.name'] ?? '',
    app: clientNode.node.props['application.name'] ?? '',
    client: session.client.id,
  }
  const created = await Promise.resolve().then(() => engine.stream_create(request)).catch(the_error)
  if (created instanceof Error || created === null || created === undefined) return null
  if (Number.isInteger(created.id)) {
    clientNode.engine_stream_id = created.id
    clientNode.node.engine_stream_id = created.id
  }
  return created
}

const cleanup_client_node = async (server, clientNode) => {
  if (clientNode.destroyed) return null
  clientNode.destroyed = true
  if (server.client_nodes !== undefined) server.client_nodes.delete(clientNode)
  const engine = server.engine ?? null
  if (Number.isInteger(clientNode.engine_stream_id) && engine !== null &&
    typeof engine.stream_destroy === 'function') {
    await Promise.resolve().then(() => engine.stream_destroy(clientNode.engine_stream_id)).catch(the_error)
  }
  for (const entry of [clientNode.memory?.activation, clientNode.memory?.data]) {
    if (entry === undefined || entry === null) continue
    await Promise.resolve().then(() => server.memory.close(entry.mem)).catch(the_error)
  }
  for (const notify of [clientNode.notify?.read, clientNode.notify?.write]) {
    if (notify === undefined || notify === null || typeof notify.close !== 'function') continue
    await Promise.resolve().then(() => notify.close()).catch(the_error)
  }
  return null
}

export const destroy_client_nodes_for_session = async (server, session) => {
  if (server.client_nodes === undefined) return
  const pending = []
  for (const clientNode of [...server.client_nodes]) {
    if (clientNode.session !== session) continue
    if (clientNode.node?.global !== null && clientNode.node?.global !== undefined) {
      unregister_global(server, clientNode.node.id)
    }
    if (clientNode.destroy_promise instanceof Promise) pending.push(clientNode.destroy_promise)
    else pending.push(cleanup_client_node(server, clientNode))
  }
  await Promise.all(pending)
}

export const create_client_node = async (server, session, props, newId, version) => {
  const direction = stream_direction(props ?? {})
  const config = normalize_props(props ?? {}, session, direction)
  const node = {
    kind: 'client',
    props: config.props,
    params: engine_node_params(),
    ports: [],
    port_specs: port_specs(direction, config.channels, config.positions),
    max_input_ports: 64,
    max_output_ports: 64,
    n_input_ports: 0,
    n_output_ports: 0,
    state: PW_NODE_STATE_IDLE,
    change_mask: PW_NODE_CHANGE_MASK_ALL,
    format: config.format,
    channels: config.channels,
    positions: config.positions,
    rate: config.rate,
    used_default_params: true,
  }
  const clientNode = {
    kind: 'client-node',
    node,
    session,
    resource: null,
    direction,
    params_by_id: new Map(),
    engine_stream_id: null,
    memory: null,
    notify: null,
    active: false,
    autoconnected: false,
    destroyed: false,
    buffers: [],
  }
  node.client_node = clientNode
  node.param_pods = (id) => client_node_param_pods(clientNode, id)
  node.enumerate_params = function enumerate_params(id, start, num) {
    return enumerate_record_pods(this, id, start, num)
  }
  node.on_destroy = () => {
    clientNode.destroy_promise = cleanup_client_node(server, clientNode)
  }
  register_node(server, node)
  if (server.client_nodes === undefined) server.client_nodes = new Set()
  server.client_nodes.add(clientNode)
  bind_client_resource(server, session, clientNode, newId, version)
  for (const port of node.ports) send_add_port(session, clientNode.resource, port)
  await setup_transport(server, session, clientNode)
  await create_engine_stream(server, clientNode, session)
  return clientNode
}

const handle_port_buffers = (server, clientNode, args) => {
  const nBuffers = Math.max(0, arg_int(args[3], 0))
  clientNode.buffers = args.slice(4, 4 + nBuffers).map((pod) => {
    const children = pod.type === SPA_TYPE_Struct ? pod.children ?? [] : []
    return {
      mem_id: arg_int(children[0], 0),
      offset: arg_int(children[1], 0),
      size: arg_int(children[2], 0),
    }
  })
  return null
}

const handle_set_active = (server, clientNode, args) => {
  const active = arg_bool(args[0], false)
  clientNode.active = active
  clientNode.node.state = active ? PW_NODE_STATE_RUNNING : PW_NODE_STATE_IDLE
  clientNode.node.change_mask = PW_NODE_CHANGE_MASK_STATE
  const engine = server.engine ?? null
  if (Number.isInteger(clientNode.engine_stream_id) && engine !== null) {
    if (active && typeof engine.stream_start === 'function') {
      Promise.resolve().then(() => engine.stream_start(clientNode.engine_stream_id)).catch(the_error)
    }
    if (typeof engine.stream_cork === 'function') {
      Promise.resolve().then(() => engine.stream_cork(clientNode.engine_stream_id, !active)).catch(the_error)
    }
  }
  broadcast_node_info(server, clientNode.node)
  return null
}

export const handle_client_node_method = async (server, session, resource, frame, args) => {
  const clientNode = resource.object
  if (clientNode === null || clientNode === undefined) {
    return send_core_error(session, frame.id, frame.seq, new Error('pw: client node missing'))
  }
  if (frame.opcode === PW_CLIENT_NODE_METHOD_UPDATE) return apply_client_update(server, clientNode, args)
  if (frame.opcode === PW_CLIENT_NODE_METHOD_PORT_UPDATE) return apply_port_update(server, clientNode, args)
  if (frame.opcode === PW_CLIENT_NODE_METHOD_SET_ACTIVE) return handle_set_active(server, clientNode, args)
  if (frame.opcode === PW_CLIENT_NODE_METHOD_EVENT) return null
  if (frame.opcode === PW_CLIENT_NODE_METHOD_PORT_BUFFERS) return handle_port_buffers(server, clientNode, args)
  if (frame.opcode === PW_CLIENT_NODE_METHOD_GET_NODE) return null
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown client-node method ${frame.opcode}`))
}

export const tick_client_nodes = async (server, counts = {}) => {
  if (server.client_nodes === undefined) return { links: 0 }
  let links = 0
  for (const clientNode of [...server.client_nodes]) {
    if (clientNode.destroyed) continue
    if (clientNode.autoconnected) continue
    if (clientNode.node?.global === null || clientNode.node?.global === undefined) continue
    if (String(clientNode.node.props?.['node.autoconnect'] ?? 'true') === 'false') {
      clientNode.autoconnected = true
      continue
    }
    const created = await autoconnect_node(server, clientNode.node, { owner: clientNode.session })
    if (Array.isArray(created) && created.length > 0) {
      clientNode.autoconnected = true
      links += created.length
      clientNode.node.state = PW_NODE_STATE_RUNNING
      clientNode.node.change_mask = PW_NODE_CHANGE_MASK_STATE
      broadcast_node_info(server, clientNode.node)
      if (counts !== null && typeof counts === 'object') counts.pw_links = links
    }
  }
  return { links }
}
