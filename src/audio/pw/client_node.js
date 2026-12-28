import { attempt } from '../../async.js'
import {
  PW_CLIENT_NODE_METHOD_EVENT,
  PW_CLIENT_NODE_METHOD_GET_NODE,
  PW_CLIENT_NODE_METHOD_PORT_BUFFERS,
  PW_CLIENT_NODE_METHOD_PORT_UPDATE,
  PW_CLIENT_NODE_METHOD_SET_ACTIVE,
  PW_CLIENT_NODE_METHOD_UPDATE,
  PW_NODE_CHANGE_MASK_ALL,
  PW_NODE_CHANGE_MASK_STATE,
  PW_NODE_STATE_IDLE,
  PW_NODE_STATE_RUNNING,
  PW_PERM_ALL,
  PW_TYPE_INTERFACE_ClientNode,
  SPA_TYPE_Struct,
} from './constants.js'
import { arg_bool, arg_int, send_core_error } from './args.js'
import { send_bound_event } from './info.js'
import { add_resource, broadcast_node_info, register_node, unregister_global } from './registry.js'
import { autoconnect_node } from './policy.js'
import { engine_node_params, enumerate_record_pods } from './objects.js'
import {
  apply_client_update,
  apply_port_update,
  client_node_param_pods,
  normalize_props,
  port_specs,
  stream_direction,
} from './client_node_update.js'
import { cleanup_client_node, create_engine_stream, send_add_port, setup_transport } from './client_node_transport.js'
const bind_client_resource = (server, session, clientNode, newId, version) => {
  const resource = add_resource(session, newId, PW_TYPE_INTERFACE_ClientNode, null, clientNode, version, PW_PERM_ALL)
  resource.kind = 'client-node'
  resource.node = clientNode.node
  clientNode.resource = resource
  send_bound_event(session, newId, clientNode.node.id, clientNode.node.props ?? {})
  return resource
}
export const destroy_client_nodes_for_session = async (server, session) => {
  if (server.client_nodes === undefined) return
  const pending = []
  for (const clientNode of [...server.client_nodes]) {
    if (clientNode.session !== session) continue
    if (clientNode.node?.global !== null && clientNode.node?.global !== undefined) {
      unregister_global(server, clientNode.node.id)
    }
    pending.push(
      clientNode.destroy_promise instanceof Promise
        ? clientNode.destroy_promise
        : cleanup_client_node(server, clientNode),
    )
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
    return { mem_id: arg_int(children[0], 0), offset: arg_int(children[1], 0), size: arg_int(children[2], 0) }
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
      attempt(() => engine.stream_start(clientNode.engine_stream_id))
    }
    if (typeof engine.stream_cork === 'function') {
      attempt(() => engine.stream_cork(clientNode.engine_stream_id, !active))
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
  if (frame.opcode === PW_CLIENT_NODE_METHOD_EVENT || frame.opcode === PW_CLIENT_NODE_METHOD_GET_NODE) return null
  if (frame.opcode === PW_CLIENT_NODE_METHOD_PORT_BUFFERS) return handle_port_buffers(server, clientNode, args)
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown client-node method ${frame.opcode}`))
}
export const tick_client_nodes = async (server, counts = {}) => {
  if (server.client_nodes === undefined) return { links: 0 }
  let links = 0
  for (const clientNode of [...server.client_nodes]) {
    if (clientNode.destroyed || clientNode.autoconnected) continue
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
