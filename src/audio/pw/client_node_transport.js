import { attempt } from '../../async.js'
import {
  PW_CLIENT_NODE_EVENT_ADD_PORT,
  PW_CLIENT_NODE_EVENT_PORT_SET_IO,
  PW_CLIENT_NODE_EVENT_PORT_USE_BUFFERS,
  PW_CLIENT_NODE_EVENT_SET_ACTIVATION,
  PW_CLIENT_NODE_EVENT_SET_IO,
  PW_CLIENT_NODE_EVENT_TRANSPORT,
  PW_CORE_EVENT_ADD_MEM,
  PW_KEY_NODE_DESCRIPTION,
  PW_KEY_NODE_NAME,
  SPA_DATA_FLAG_READWRITE,
  SPA_DATA_MemFd,
  SPA_IO_Clock,
  SPA_IO_Position,
} from './constants.js'
import { encode_add_mem_event } from './info.js'
import { dict_pod, fd_pod, id_pod, int_pod, struct_pod } from './pod.js'
import { create_pw_notify } from './mem.js'
import { pulse_from_spa_format, spa_to_pulse_format } from './spa_format.js'
import { SAMPLE_S16LE } from '../pulse/constants.js'
const PERIOD_FRAMES = 1024
const BUFFER_COUNT = 4
const ACTIVATION_SIZE = 4096
const CLOCK_SIZE = 160
const POSITION_SIZE = 1688
const POSITION_OFFSET = CLOCK_SIZE
const IO_OFFSET = CLOCK_SIZE + POSITION_SIZE
const IO_SIZE = 128
const encode_node_event = (session, resource, event, args, fds = []) => {
  session.send(resource.id, event, struct_pod(args), fds)
}
export const send_add_port = (session, resource, port) => {
  const props = {
    'port.name': port.name,
    'port.id': String(port.portId),
    'audio.channel': port.channel,
    'port.direction': port.direction === 0 ? 'in' : 'out',
    'format.dsp': '32 bit float mono audio',
  }
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_ADD_PORT, [
    int_pod(port.direction),
    id_pod(port.portId),
    dict_pod(props),
  ])
}
const send_add_mem = (session, memId, mem) =>
  session.send(0, PW_CORE_EVENT_ADD_MEM, encode_add_mem_event(memId, SPA_DATA_MemFd, 0, SPA_DATA_FLAG_READWRITE), [
    mem.fd,
  ])
const allocate_memory = async (server, size, name) => {
  const mem = await attempt(() => server.memory.create(size, name))
  if (mem instanceof Error) return mem
  const memId = server.next_mem_id
  server.next_mem_id += 1
  return { memId, mem }
}
const send_set_io = (session, resource, id, memId, offset, size) => {
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_SET_IO, [
    id_pod(id),
    int_pod(memId),
    int_pod(offset),
    int_pod(size),
  ])
}
const send_port_use_buffers = (session, resource, port, memId, buffers) => {
  const entries = buffers.map((entry) =>
    struct_pod([
      int_pod(memId),
      int_pod(entry.offset),
      int_pod(entry.size),
      int_pod(1),
      int_pod(SPA_DATA_MemFd),
      int_pod(SPA_DATA_FLAG_READWRITE),
      int_pod(-1),
      int_pod(entry.size),
      int_pod(4),
    ])
  )
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_PORT_USE_BUFFERS, [
    int_pod(port.direction),
    id_pod(port.portId),
    id_pod(0),
    int_pod(0),
    int_pod(buffers.length),
    ...entries,
  ])
}
const send_port_set_io = (session, resource, port, memId, offset, size) => {
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_PORT_SET_IO, [
    int_pod(port.direction),
    id_pod(port.portId),
    id_pod(0),
    id_pod(1),
    int_pod(memId),
    int_pod(offset),
    int_pod(size),
  ])
}
const create_notify = (server, clientNode, offset) => {
  const shim = server.options?.shim ?? server.service?.transport?.shim
  return attempt(() => create_pw_notify({ shim, path: server.runtime_path, counter: clientNode.node.id * 2 + offset }))
}
export const setup_transport = async (server, session, clientNode) => {
  const activation = await allocate_memory(server, ACTIVATION_SIZE, 'dominux-pw-activation')
  if (activation instanceof Error) return null
  const dataSize = Math.max(ACTIVATION_SIZE * 2, clientNode.node.ports.length * BUFFER_COUNT * PERIOD_FRAMES * 4)
  const data = await allocate_memory(server, dataSize, 'dominux-pw-buffers')
  if (data instanceof Error) {
    await attempt(() => server.memory.close(activation.mem))
    return null
  }
  send_add_mem(session, activation.memId, activation.mem)
  send_add_mem(session, data.memId, data.mem)
  const notifyRead = await create_notify(server, clientNode, 0)
  const notifyWrite = await create_notify(server, clientNode, 1)
  if (notifyRead instanceof Error || notifyWrite instanceof Error) {
    await attempt(() => server.memory.close(activation.mem))
    await attempt(() => server.memory.close(data.mem))
    return null
  }
  clientNode.memory = { activation, data }
  clientNode.notify = { read: notifyRead, write: notifyWrite }
  const resource = clientNode.resource
  const nodeId = clientNode.node.id
  let ioOffset = IO_OFFSET
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_TRANSPORT, [
    fd_pod(0),
    fd_pod(1),
    int_pod(activation.memId),
    int_pod(0),
    int_pod(ACTIVATION_SIZE),
  ], [notifyWrite.fd, notifyRead.fd])
  encode_node_event(session, resource, PW_CLIENT_NODE_EVENT_SET_ACTIVATION, [
    int_pod(nodeId),
    fd_pod(0),
    int_pod(activation.memId),
    int_pod(0),
    int_pod(ACTIVATION_SIZE),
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
export const create_engine_stream = async (server, clientNode, session) => {
  const engine = server.engine ?? null
  if (engine === null || engine === undefined || typeof engine.stream_create !== 'function') return null
  const pulseFormat = spa_to_pulse_format(clientNode.node.format) ?? SAMPLE_S16LE
  const format = pulse_from_spa_format({
    format: clientNode.node.format,
    rate: clientNode.node.rate,
    channels: clientNode.node.channels,
  }, { format: pulseFormat })
  const created = await attempt(() =>
    engine.stream_create({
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
    })
  )
  if (created instanceof Error || created === null || created === undefined) return null
  if (Number.isInteger(created.id)) {
    clientNode.engine_stream_id = created.id
    clientNode.node.engine_stream_id = created.id
  }
  return created
}
export const cleanup_client_node = async (server, clientNode) => {
  if (clientNode.destroyed) return null
  clientNode.destroyed = true
  if (server.client_nodes !== undefined) server.client_nodes.delete(clientNode)
  const engine = server.engine ?? null
  if (Number.isInteger(clientNode.engine_stream_id) && engine !== null && typeof engine.stream_destroy === 'function') {
    await attempt(() => engine.stream_destroy(clientNode.engine_stream_id))
  }
  for (const entry of [clientNode.memory?.activation, clientNode.memory?.data]) {
    if (entry === undefined || entry === null) continue
    await attempt(() => server.memory.close(entry.mem))
  }
  for (const notify of [clientNode.notify?.read, clientNode.notify?.write]) {
    if (notify === undefined || notify === null || typeof notify.close !== 'function') continue
    await attempt(() => notify.close())
  }
  return null
}
