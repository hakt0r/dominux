import {
  PW_CLIENT_EVENT_INFO,
  PW_CORE_EVENT_BOUND_ID,
  PW_CORE_EVENT_BOUND_PROPS,
  PW_CORE_EVENT_INFO,
  PW_CORE_EVENT_REMOVE_ID,
  PW_FACTORY_EVENT_INFO,
  PW_LINK_EVENT_INFO,
  PW_METADATA_EVENT_PROPERTY,
  PW_MODULE_EVENT_INFO,
  PW_NODE_EVENT_INFO,
  PW_NODE_PERM_MASK,
  PW_PERM_ALL,
  PW_PORT_EVENT_INFO,
  PW_PORT_PERM_MASK,
  PW_REGISTRY_EVENT_GLOBAL,
  PW_REGISTRY_EVENT_GLOBAL_REMOVE,
  PW_TYPE_INTERFACE_Client,
  PW_TYPE_INTERFACE_Core,
  PW_TYPE_INTERFACE_Factory,
  PW_TYPE_INTERFACE_Link,
  PW_TYPE_INTERFACE_Metadata,
  PW_TYPE_INTERFACE_Module,
  PW_TYPE_INTERFACE_Node,
  PW_TYPE_INTERFACE_Port,
  PW_VERSION_METADATA,
  PW_VERSION_NODE,
  PW_VERSION_PORT,
  SPA_ID_INVALID,
} from './constants.js'
import {
  encode_client_info,
  encode_core_info,
  encode_factory_info,
  encode_global_event,
  encode_global_remove_event,
  encode_link_info,
  encode_metadata_property,
  encode_module_info,
  encode_node_info,
  encode_port_info,
  encode_remove_id_event,
  send_bound_event,
} from './info.js'
import { create_metadata_store } from './metadata.js'
import { engine_node_record, engine_port_record } from './objects.js'
export const send_resources = (resources, opcode, payload) => {
  for (const resource of [...resources]) resource.session.send(resource.id, opcode, payload)
}
const broadcast_registry = (server, opcode, payload) => {
  for (const session of server.sessions) {
    for (const resource of session.resources.values()) {
      if (resource.type === 'PipeWire:Interface:Registry') session.send(resource.id, opcode, payload)
    }
  }
}
export const broadcast_registry_global = (server, global) =>
  broadcast_registry(server, PW_REGISTRY_EVENT_GLOBAL, encode_global_event(global))
export const broadcast_registry_global_remove = (server, id) =>
  broadcast_registry(server, PW_REGISTRY_EVENT_GLOBAL_REMOVE, encode_global_remove_event(id))
const broadcast_global_object = (object, opcode, payload) => {
  if (object?.global === undefined || object.global === null) return
  send_resources(object.global.resources, opcode, payload)
}
export const broadcast_node_info = (server, node) =>
  broadcast_global_object(node, PW_NODE_EVENT_INFO, encode_node_info(node))
export const broadcast_port_info = (server, port) =>
  broadcast_global_object(port, PW_PORT_EVENT_INFO, encode_port_info(port))
export const broadcast_client_info = (session) => {
  const payload = encode_client_info(session.client)
  for (const resource of session.resources.values()) {
    if (resource.type === PW_TYPE_INTERFACE_Client) session.send(resource.id, PW_CLIENT_EVENT_INFO, payload)
  }
}
const broadcast_metadata_event = (server, record, event) =>
  broadcast_global_object(record, PW_METADATA_EVENT_PROPERTY, encode_metadata_property(event))
export const add_global = (server, options) => {
  const object = options.object ?? null
  const id = server.next_global_id
  server.next_global_id += 1
  const serial = server.next_serial
  server.next_serial += 1
  let props = { ...(options.props ?? {}) }
  if (object !== null && object.props !== undefined && object.props !== null && typeof object.props === 'object') {
    props = object.props
  }
  props['object.id'] = String(id)
  props['object.serial'] = String(serial)
  const global = {
    id,
    type: options.type,
    version: options.version ?? 0,
    permissions: options.permissions ?? PW_PERM_ALL,
    props,
    object,
    kind: options.kind ?? 'object',
    resources: new Set(),
    serial,
  }
  server.globals.set(id, global)
  if (object !== null) {
    object.global = global
    object.id = id
    if (object.props !== undefined) object.props = props
  }
  if (options.broadcast !== false) broadcast_registry_global(server, global)
  return global
}
export const register_metadata_object = (server, name, props, ownerResources = []) => {
  const record = {
    kind: 'metadata',
    name,
    props: { 'metadata.name': name, ...props },
    store: null,
    global: null,
    ownerResources,
  }
  record.store = create_metadata_store({ on_change: (event) => broadcast_metadata_event(server, record, event) })
  const global = add_global(server, {
    type: PW_TYPE_INTERFACE_Metadata,
    version: PW_VERSION_METADATA,
    permissions: PW_PERM_ALL,
    props: record.props,
    object: record,
    kind: 'metadata',
  })
  record.global = global
  record.props = global.props
  server.metadata.set(name, record)
  return record
}
export const register_node = (server, node) => {
  const specs = Array.isArray(node.port_specs) ? node.port_specs : []
  if (!Number.isInteger(node.n_input_ports)) node.n_input_ports = specs.filter((spec) => spec.direction === 0).length
  if (!Number.isInteger(node.n_output_ports)) node.n_output_ports = specs.filter((spec) => spec.direction === 1).length
  if (!Array.isArray(node.ports)) node.ports = []
  const global = add_global(server, {
    type: PW_TYPE_INTERFACE_Node,
    version: PW_VERSION_NODE,
    permissions: PW_NODE_PERM_MASK,
    props: node.props,
    object: node,
    kind: 'node',
  })
  server.nodes.set(node.id, node)
  for (const spec of specs) register_port(server, engine_port_record(node, spec))
  return global
}
export const register_port = (server, port) => {
  const node = port.node
  port.props['node.id'] = String(node.id)
  const global = add_global(server, {
    type: PW_TYPE_INTERFACE_Port,
    version: PW_VERSION_PORT,
    permissions: PW_PORT_PERM_MASK,
    props: port.props,
    object: port,
    kind: 'port',
  })
  server.ports.set(port.id, port)
  if (node !== null && node !== undefined) {
    if (!node.ports.includes(port)) node.ports.push(port)
    if (port.kind !== 'client-adapter') {
      node.n_input_ports = node.ports.filter((entry) => entry.direction === 0).length
      node.n_output_ports = node.ports.filter((entry) => entry.direction === 1).length
    }
  }
  return global
}
const engine_key = (kind, name) => `${kind}:${name}`
export const sync_engine_nodes = (server) => {
  const wanted = new Map()
  for (const endpoint of server.state.sinks.values()) wanted.set(engine_key('sink', endpoint.name), endpoint)
  for (const source of server.state.sources.values()) {
    if (source.monitor_of !== SPA_ID_INVALID && source.monitor_of !== undefined) continue
    wanted.set(engine_key('source', source.name), source)
  }
  for (const [key, node] of [...server.engine_nodes.entries()]) {
    if (wanted.has(key)) continue
    if (node.global !== null && node.global !== undefined) unregister_global(server, node.id)
    server.engine_nodes.delete(key)
  }
  for (const [key, endpoint] of wanted.entries()) {
    const existing = server.engine_nodes.get(key) ?? null
    if (existing !== null) {
      existing.endpoint = endpoint
      const nextState = endpoint.state === 0 ? 3 : endpoint.state === 1 ? 2 : 1
      if (existing.state !== nextState) {
        existing.state = nextState
        existing.change_mask = 0x4
        broadcast_node_info(server, existing)
      }
      continue
    }
    const node = engine_node_record(endpoint, key.startsWith('sink:') ? 'sink' : 'source')
    register_node(server, node)
    server.engine_nodes.set(key, node)
  }
}
export const add_resource = (session, resourceId, type, global, object, version, permissions) => {
  const resource = {
    id: resourceId,
    session,
    type,
    version,
    permissions,
    global,
    object,
    kind: global?.kind ?? object?.kind ?? 'object',
    owns_link: false,
    owns_metadata: false,
    subscriptions: new Set(),
  }
  session.resources.set(resourceId, resource)
  if (global !== null && global !== undefined) global.resources.add(resource)
  return resource
}
const INITIAL_EVENTS = Object.freeze({
  [PW_TYPE_INTERFACE_Client]: [PW_CLIENT_EVENT_INFO, encode_client_info],
  [PW_TYPE_INTERFACE_Module]: [PW_MODULE_EVENT_INFO, encode_module_info],
  [PW_TYPE_INTERFACE_Factory]: [PW_FACTORY_EVENT_INFO, encode_factory_info],
  [PW_TYPE_INTERFACE_Node]: [PW_NODE_EVENT_INFO, encode_node_info],
  [PW_TYPE_INTERFACE_Port]: [PW_PORT_EVENT_INFO, encode_port_info],
  [PW_TYPE_INTERFACE_Link]: [PW_LINK_EVENT_INFO, encode_link_info],
})
const send_initial_events = (session, resource) => {
  const object = resource.object
  if (resource.type === PW_TYPE_INTERFACE_Core) {
    session.send(resource.id, PW_CORE_EVENT_INFO, encode_core_info(resource.session.server.core.info))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Metadata) {
    for (const entry of object.store.list()) {
      session.send(resource.id, PW_METADATA_EVENT_PROPERTY, encode_metadata_property(entry))
    }
    return
  }
  const entry = INITIAL_EVENTS[resource.type]
  if (entry !== undefined) session.send(resource.id, entry[0], entry[1](object))
}
export const bind_global = (session, resourceId, globalId, requestedType, requestedVersion) => {
  const server = session.server
  const global = server.globals.get(globalId) ?? null
  if (global === null) return Object.assign(new Error(`no global ${globalId}`), { code: -2 })
  if (requestedType !== undefined && requestedType !== null && requestedType !== '' && global.type !== requestedType) {
    return Object.assign(new Error(`no interface ${requestedType}`), { code: -38 })
  }
  const version = Number.isInteger(requestedVersion) ? requestedVersion : global.version
  if (version > global.version) {
    return Object.assign(new Error(`interface version ${version} > ${global.version}`), { code: -71 })
  }
  const resource = add_resource(session, resourceId, global.type, global, global.object, version, global.permissions)
  send_bound_event(session, resourceId, global.id, global.props)
  send_initial_events(session, resource)
  return resource
}
export const detach_resource = (session, resource, sendRemoveId = true) => {
  if (resource === null || resource === undefined) return
  if (session.resources.get(resource.id) === resource) session.resources.delete(resource.id)
  if (resource.global !== null && resource.global !== undefined) resource.global.resources.delete(resource)
  if (sendRemoveId) session.send(0, PW_CORE_EVENT_REMOVE_ID, encode_remove_id_event(resource.id))
}
const cleanup_link = (server, link) => {
  if (link === null || link === undefined) return
  server.links.delete(link.id)
  link.outputPort?.links?.delete(link)
  link.inputPort?.links?.delete(link)
  if (link.outputPort) link.outputPort.linked_count = link.outputPort.links?.size ?? 0
  if (link.inputPort) link.inputPort.linked_count = link.inputPort.links?.size ?? 0
}
const cleanup_port = (server, port) => {
  if (port === null || port === undefined) return
  server.ports.delete(port.id)
  const node = port.node ?? null
  if (node !== null && Array.isArray(node.ports)) {
    node.ports = node.ports.filter((entry) => entry !== port)
    node.n_input_ports = node.ports.filter((entry) => entry.direction === 0).length
    node.n_output_ports = node.ports.filter((entry) => entry.direction === 1).length
  }
}
const cleanup_node = (server, node) => {
  server.nodes.delete(node.id)
  for (const port of [...node.ports]) {
    if (port.global !== null && port.global !== undefined) unregister_global(server, port.id)
  }
  for (const link of [...server.links.values()]) {
    if (link.output_node_id === node.id || link.input_node_id === node.id) unregister_global(server, link.id)
  }
  if (typeof node.on_destroy === 'function') node.on_destroy()
}
export const unregister_global = (server, id) => {
  const global = server.globals.get(id) ?? null
  if (global === null) return null
  server.globals.delete(id)
  broadcast_registry_global_remove(server, id)
  for (const resource of [...global.resources]) detach_resource(resource.session, resource, true)
  global.resources.clear()
  const object = global.object
  if (global.kind === 'node') cleanup_node(server, object)
  else if (global.kind === 'port') cleanup_port(server, object)
  else if (global.kind === 'link') cleanup_link(server, object)
  else if (global.kind === 'metadata') {
    if (server.metadata.get(object.name) === object) server.metadata.delete(object.name)
    if (server.metadata_default === object) server.metadata_default = null
  }
  return global
}
export const destroy_resource = (session, resourceId) => {
  const server = session.server
  const resource = session.resources.get(resourceId) ?? null
  if (resource === null) return Object.assign(new Error(`unknown resource ${resourceId}`), { code: -2 })
  const link = resource.kind === 'link' ? resource.object : null
  const metadata = resource.kind === 'metadata' ? resource.object : null
  const clientNode = resource.kind === 'client-node' ? resource.object : null
  detach_resource(session, resource, true)
  if (clientNode !== null && clientNode.node?.global !== null) {
    unregister_global(server, clientNode.node.id)
  } else if (link !== null && link.owner === session && link.linger !== true) {
    if (link.global !== null && link.global !== undefined) unregister_global(server, link.id)
  } else if (metadata !== null && metadata.factory_owned === true) {
    if (metadata.global !== null && metadata.global !== undefined) unregister_global(server, metadata.global.id)
  }
  return null
}
