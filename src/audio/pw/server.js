// server — PipeWire server state: globals, registry, factories, nodes and links.

import { VERSION } from '../../version.js'
import {
  PW_CLIENT_CHANGE_MASK_PROPS,
  PW_FACTORY_CHANGE_MASK_PROPS,
  PW_LINK_CHANGE_MASK_ALL,
  PW_LINK_STATE_ACTIVE,
  PW_LINK_STATE_NEGOTIATING,
  PW_MODULE_CHANGE_MASK_PROPS,
  PW_NODE_PERM_MASK,
  PW_PERM_ALL,
  PW_PERM_R,
  PW_PERM_X,
  PW_PORT_PERM_MASK,
  PW_TYPE_INTERFACE_Client,
  PW_TYPE_INTERFACE_ClientNode,
  PW_TYPE_INTERFACE_Core,
  PW_TYPE_INTERFACE_Factory,
  PW_TYPE_INTERFACE_Link,
  PW_TYPE_INTERFACE_Metadata,
  PW_TYPE_INTERFACE_Module,
  PW_TYPE_INTERFACE_Node,
  PW_TYPE_INTERFACE_Port,
  PW_VERSION_CLIENT,
  PW_VERSION_CLIENT_NODE,
  PW_VERSION_CORE,
  PW_VERSION_FACTORY,
  PW_VERSION_LINK,
  PW_VERSION_METADATA,
  PW_VERSION_MODULE,
  PW_VERSION_NODE,
  PW_VERSION_PORT,
  PW_CORE_EVENT_ADD_MEM,
  PW_CORE_EVENT_BOUND_ID,
  PW_CORE_EVENT_BOUND_PROPS,
  PW_CORE_EVENT_DONE,
  PW_CORE_EVENT_INFO,
  PW_CORE_EVENT_REMOVE_ID,
  PW_LINK_EVENT_INFO,
  PW_NODE_EVENT_INFO,
  PW_PORT_EVENT_INFO,
  PW_CLIENT_EVENT_INFO,
  PW_MODULE_EVENT_INFO,
  PW_FACTORY_EVENT_INFO,
  PW_METADATA_EVENT_PROPERTY,
  PW_REGISTRY_EVENT_GLOBAL,
  PW_REGISTRY_EVENT_GLOBAL_REMOVE,
  SPA_ID_INVALID,
} from './constants.js'
import {
  encode_add_mem_event,
  encode_bound_id_event,
  encode_bound_props_event,
  encode_client_info,
  encode_done_event,
  encode_factory_info,
  encode_global_event,
  encode_global_remove_event,
  encode_link_info,
  encode_metadata_property,
  encode_module_info,
  encode_node_info,
  encode_port_info,
  encode_remove_id_event,
  encode_core_info,
} from './info.js'
import { create_pw_memory } from './mem.js'
import { create_metadata_store, parse_default_name } from './metadata.js'
import { engine_node_record, engine_port_record } from './objects.js'
import {
  apply_metadata_defaults,
  find_node,
  find_port,
  link_props_for,
  sync_default_metadata,
} from './policy.js'
import { tick_client_nodes, destroy_client_nodes_for_session } from './client_node.js'

const the_error = (error) => error
const as_dict = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

const module_record = (server, name, description) => ({
  kind: 'module',
  name,
  filename: null,
  args: null,
  props: {
    'module.name': name,
    'module.description': description,
    'module.author': 'dominux',
    'module.version': VERSION,
  },
  change_mask: PW_MODULE_CHANGE_MASK_PROPS,
})

const factory_record = (server, name, type, version, moduleId, usage) => ({
  kind: 'factory',
  name,
  type,
  version,
  module_id: moduleId,
  props: {
    'factory.name': name,
    'factory.type.name': type,
    'factory.type.version': String(version),
    'factory.usage': usage,
    'module.id': String(moduleId),
  },
  change_mask: PW_FACTORY_CHANGE_MASK_PROPS,
})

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

export const broadcast_registry_global = (server, global) => {
  const payload = encode_global_event(global)
  for (const session of server.sessions) {
    for (const resource of session.resources.values()) {
      if (resource.type !== 'PipeWire:Interface:Registry') continue
      session.send(resource.id, PW_REGISTRY_EVENT_GLOBAL, payload)
    }
  }
}

export const broadcast_registry_global_remove = (server, id) => {
  const payload = encode_global_remove_event(id)
  for (const session of server.sessions) {
    for (const resource of session.resources.values()) {
      if (resource.type !== 'PipeWire:Interface:Registry') continue
      session.send(resource.id, PW_REGISTRY_EVENT_GLOBAL_REMOVE, payload)
    }
  }
}

export const broadcast_node_info = (server, node) => {
  if (node?.global === undefined || node.global === null) return
  const payload = encode_node_info(node)
  for (const resource of [...node.global.resources]) {
    resource.session.send(resource.id, PW_NODE_EVENT_INFO, payload)
  }
}

export const broadcast_port_info = (server, port) => {
  if (port?.global === undefined || port.global === null) return
  const payload = encode_port_info(port)
  for (const resource of [...port.global.resources]) {
    resource.session.send(resource.id, PW_PORT_EVENT_INFO, payload)
  }
}

export const broadcast_link_info = (server, link) => {
  if (link?.global === undefined || link.global === null) return
  const payload = encode_link_info(link)
  for (const resource of [...link.global.resources]) {
    resource.session.send(resource.id, PW_LINK_EVENT_INFO, payload)
  }
}

export const broadcast_client_info = (session) => {
  const payload = encode_client_info(session.client)
  for (const resource of session.resources.values()) {
    if (resource.type === PW_TYPE_INTERFACE_Client) session.send(resource.id, PW_CLIENT_EVENT_INFO, payload)
  }
}

const broadcast_metadata_event = (server, record, event) => {
  if (record?.global === undefined || record.global === null) return
  const payload = encode_metadata_property(event)
  for (const resource of [...record.global.resources]) {
    resource.session.send(resource.id, PW_METADATA_EVENT_PROPERTY, payload)
  }
}

const register_metadata_object = (server, name, props, ownerResources = []) => {
  const record = {
    kind: 'metadata',
    name,
    props: { 'metadata.name': name, ...props },
    store: null,
    global: null,
    ownerResources,
  }
  record.store = create_metadata_store({
    on_change: (event) => broadcast_metadata_event(server, record, event),
  })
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
  if (!Number.isInteger(node.n_input_ports)) {
    node.n_input_ports = specs.filter((spec) => spec.direction === 0).length
  }
  if (!Number.isInteger(node.n_output_ports)) {
    node.n_output_ports = specs.filter((spec) => spec.direction === 1).length
  }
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
  for (const spec of specs) {
    const port = engine_port_record(node, spec)
    register_port(server, port)
  }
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

const sync_engine_nodes = async (server) => {
  const wanted = new Map()
  for (const endpoint of server.state.sinks.values()) wanted.set(engine_key('sink', endpoint.name), endpoint)
  for (const source of server.state.sources.values()) {
    if (source.monitor_of !== SPA_ID_INVALID && source.monitor_of !== undefined) continue
    wanted.set(engine_key('source', source.name), source)
  }
  for (const [key, node] of [...server.engine_nodes.entries()]) {
    if (!wanted.has(key)) {
      if (node.global !== null && node.global !== undefined) unregister_global(server, node.id)
      server.engine_nodes.delete(key)
    }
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
    const kind = key.startsWith('sink:') ? 'sink' : 'source'
    const node = engine_node_record(endpoint, kind)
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

export const bind_global = (session, resourceId, globalId, requestedType, requestedVersion) => {
  const server = session.server
  const global = server.globals.get(globalId) ?? null
  if (global === null) return Object.assign(new Error(`no global ${globalId}`), { code: -2 })
  if (requestedType !== undefined && requestedType !== null && requestedType !== '' && global.type !== requestedType) {
    return Object.assign(new Error(`no interface ${requestedType}`), { code: -38 })
  }
  const version = Number.isInteger(requestedVersion) ? requestedVersion : global.version
  if (version > global.version) return Object.assign(new Error(`interface version ${version} > ${global.version}`), { code: -71 })
  const resource = add_resource(session, resourceId, global.type, global, global.object, version, global.permissions)
  const props = global.props ?? {}
  if (session.coreVersion >= 4) {
    session.send(0, PW_CORE_EVENT_BOUND_PROPS, encode_bound_props_event(resourceId, global.id, props))
  } else {
    session.send(0, PW_CORE_EVENT_BOUND_ID, encode_bound_id_event(resourceId, global.id))
  }
  send_initial_events(session, resource)
  return resource
}

const send_initial_events = (session, resource) => {
  const object = resource.object
  if (resource.type === PW_TYPE_INTERFACE_Core) {
    session.send(resource.id, PW_CORE_EVENT_INFO, encode_core_info(resource.session.server.core.info))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Client) {
    session.send(resource.id, PW_CLIENT_EVENT_INFO, encode_client_info(object))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Module) {
    session.send(resource.id, PW_MODULE_EVENT_INFO, encode_module_info(object))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Factory) {
    session.send(resource.id, PW_FACTORY_EVENT_INFO, encode_factory_info(object))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Node) {
    session.send(resource.id, PW_NODE_EVENT_INFO, encode_node_info(object))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Port) {
    session.send(resource.id, PW_PORT_EVENT_INFO, encode_port_info(object))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Link) {
    session.send(resource.id, PW_LINK_EVENT_INFO, encode_link_info(object))
    return
  }
  if (resource.type === PW_TYPE_INTERFACE_Metadata) {
    for (const entry of object.store.list()) {
      session.send(resource.id, PW_METADATA_EVENT_PROPERTY, encode_metadata_property(entry))
    }
  }
}

export const detach_resource = (session, resource, sendRemoveId = true) => {
  if (resource === null || resource === undefined) return
  if (session.resources.get(resource.id) === resource) session.resources.delete(resource.id)
  if (resource.global !== null && resource.global !== undefined) {
    resource.global.resources.delete(resource)
  }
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
    if (link.output_node_id === node.id || link.input_node_id === node.id) {
      unregister_global(server, link.id)
    }
  }
  if (typeof node.on_destroy === 'function') node.on_destroy()
}

export const unregister_global = (server, id) => {
  const global = server.globals.get(id) ?? null
  if (global === null) return null
  server.globals.delete(id)
  broadcast_registry_global_remove(server, id)
  for (const resource of [...global.resources]) {
    detach_resource(resource.session, resource, true)
  }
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

export const create_link = async (options = {}) => {
  const server = options.server
  const outputPort = options.outputPort
  const inputPort = options.inputPort
  if (outputPort === null || outputPort === undefined) return new Error('pw link: unknown output port')
  if (inputPort === null || inputPort === undefined) return new Error('pw link: unknown input port')
  if (outputPort.id === inputPort.id) return new Error('pw link: cannot link a port to itself')
  if (outputPort.direction !== 1) return new Error('pw link: output port must have output direction')
  if (inputPort.direction !== 0) return new Error('pw link: input port must have input direction')
  for (const existing of server.links.values()) {
    if (existing.output_port_id === outputPort.id && existing.input_port_id === inputPort.id) {
      return existing
    }
  }
  const link = {
    kind: 'link',
    outputPort,
    inputPort,
    output_node_id: outputPort.nodeId,
    output_port_id: outputPort.id,
    input_node_id: inputPort.nodeId,
    input_port_id: inputPort.id,
    state: options.state ?? PW_LINK_STATE_NEGOTIATING,
    error: null,
    format: options.format ?? null,
    change_mask: PW_LINK_CHANGE_MASK_ALL,
    owner: options.owner ?? null,
    linger: options.linger === true,
    props: {
      ...(options.props ?? {}),
      ...link_props_for({
        output_node_id: outputPort.nodeId,
        output_port_id: outputPort.id,
        input_node_id: inputPort.nodeId,
        input_port_id: inputPort.id,
      }),
    },
  }
  add_global(server, {
    type: PW_TYPE_INTERFACE_Link,
    version: PW_VERSION_LINK,
    permissions: PW_PERM_R | PW_PERM_X,
    props: link.props,
    object: link,
    kind: 'link',
  })
  link.props = link.global.props
  server.links.set(link.id, link)
  if (outputPort.links === undefined) outputPort.links = new Set()
  if (inputPort.links === undefined) inputPort.links = new Set()
  outputPort.links.add(link)
  inputPort.links.add(link)
  outputPort.linked_count = outputPort.links.size
  inputPort.linked_count = inputPort.links.size
  if (options.state === undefined) {
    link.state = PW_LINK_STATE_ACTIVE
    link.change_mask = PW_LINK_CHANGE_MASK_ALL
  }
  return link
}

const create_link_from_factory = async (server, session, props, newId) => {
  const outputNodeRef = props['link.output.node'] ?? null
  const inputNodeRef = props['link.input.node'] ?? null
  const outputNode = outputNodeRef === null ? null : find_node(server, outputNodeRef)
  const inputNode = inputNodeRef === null ? null : find_node(server, inputNodeRef)
  if (outputNodeRef !== null && outputNode === null) return new Error(`pw link: unknown output node ${outputNodeRef}`)
  if (inputNodeRef !== null && inputNode === null) return new Error(`pw link: unknown input node ${inputNodeRef}`)
  const outputRef = props['link.output.port'] ?? null
  const inputRef = props['link.input.port'] ?? null
  const outputPort = find_port(server, outputNode, 1, outputRef)
  const inputPort = find_port(server, inputNode, 0, inputRef)
  if (outputPort === null) return new Error(`pw link: unknown output port ${outputRef ?? ''}`)
  if (inputPort === null) return new Error(`pw link: unknown input port ${inputRef ?? ''}`)
  const linger = props['object.linger'] === 'true' || props['object.linger'] === true
  const link = await create_link({
    server,
    outputPort,
    inputPort,
    owner: session,
    linger,
    ...{ props: { 'factory.id': String(session.server.factories.get('link-factory')?.global?.id ?? 0) } },
  })
  if (link instanceof Error) return link
  const resource = bind_global(session, newId, link.id, PW_TYPE_INTERFACE_Link, PW_VERSION_LINK)
  if (resource instanceof Error) return resource
  resource.owns_link = !linger
  return link
}

const create_metadata_from_factory = (server, session, props, newId) => {
  const name = typeof props['metadata.name'] === 'string' && props['metadata.name'] !== ''
    ? props['metadata.name']
    : 'default'
  const record = register_metadata_object(server, name, {
    'factory.id': String(server.factories.get('metadata')?.global?.id ?? 0),
    'module.id': String(server.factories.get('metadata')?.module_id ?? 0),
    'client.id': String(session.client.id),
  })
  record.factory_owned = true
  const resource = bind_global(session, newId, record.global.id, PW_TYPE_INTERFACE_Metadata, PW_VERSION_METADATA)
  if (resource instanceof Error) return resource
  resource.owns_metadata = true
  if (typeof props['metadata.values'] === 'string') {
    let parsed = null
    try {
      parsed = JSON.parse(props['metadata.values'])
    } catch (error) {
      parsed = null
    }
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (entry === null || typeof entry !== 'object' || typeof entry.key !== 'string') continue
        const subject = Number.isInteger(entry.id) ? entry.id : 0
        const value = typeof entry.value === 'string' ? entry.value : JSON.stringify(entry.value)
        record.store.set(subject, entry.key, entry.type ?? 'Spa:String:JSON', value)
      }
    }
  }
  return record
}

export const create_object = async (server, session, factoryName, type, version, props, newId) => {
  const factory = server.factories.get(factoryName) ?? null
  if (factory === null) return Object.assign(new Error(`unknown factory name ${factoryName}`), { code: -2 })
  if (type !== undefined && type !== null && type !== '' && factory.type !== type) {
    return Object.assign(new Error('wrong resource type/version'), { code: -22 })
  }
  if (Number.isInteger(version) && version > factory.version) {
    return Object.assign(new Error('wrong resource type/version'), { code: -22 })
  }
  if (factoryName === 'link-factory') return create_link_from_factory(server, session, props, newId)
  if (factoryName === 'metadata') return create_metadata_from_factory(server, session, props, newId)
  if (factoryName === 'client-node') {
    const { create_client_node } = await import('./client_node.js')
    return create_client_node(server, session, props, newId, version)
  }
  return Object.assign(new Error(`factory ${factoryName} is not supported`), { code: -38 })
}

export const disconnect = async (server, session) => {
  const index = server.sessions.indexOf(session)
  if (index >= 0) server.sessions.splice(index, 1)
  await Promise.resolve().then(() => destroy_client_nodes_for_session(server, session)).catch(the_error)
  for (const link of [...server.links.values()]) {
    if (link.owner === session && link.linger !== true) {
      unregister_global(server, link.id)
    }
  }
  for (const resource of [...session.resources.values()]) {
    if (resource.owns_metadata === true && resource.object?.factory_owned === true) {
      if (resource.object.global !== null) unregister_global(server, resource.object.global.id)
    } else if (resource.kind === 'link' && resource.owns_link === true && resource.object?.linger !== true) {
      if (resource.object?.global !== null) unregister_global(server, resource.object.id)
    }
    detach_resource(session, resource, false)
  }
  const clientGlobalId = session.client?.id ?? null
  if (clientGlobalId !== null) {
    const global = server.globals.get(clientGlobalId) ?? null
    if (global !== null) {
      server.globals.delete(clientGlobalId)
      broadcast_registry_global_remove(server, clientGlobalId)
      for (const resource of [...global.resources]) detach_resource(resource.session, resource, false)
      global.resources.clear()
    }
  }
  return null
}

export const memory_send = (server, resource, id, type, flags, mem) => {
  const session = resource.session
  const fdIndex = 0
  session.send(0, PW_CORE_EVENT_ADD_MEM,
    encode_add_mem_event(id, type, fdIndex, flags), [mem.fd])
}

export const tick = async (server, counts = {}) => {
  await sync_engine_nodes(server)
  sync_default_metadata(server)
  await tick_client_nodes(server, counts)
}

export const create_pw_server = async (service, options = {}) => {
  const server = {
    service,
    state: service.state,
    engine: service.engine,
    config: service.config ?? {},
    log: typeof options.log === 'function' ? options.log : (service.log ?? (() => {})),
    globals: new Map(),
    nodes: new Map(),
    ports: new Map(),
    links: new Map(),
    metadata: new Map(),
    metadata_default: null,
    factories: new Map(),
    modules: new Map(),
    engine_nodes: new Map(),
    sessions: [],
    client_nodes: new Set(),
    next_global_id: 0,
    next_serial: 0,
    next_counter: 1,
    runtime_path: options.paths?.pipewire ?? options.paths?.pulse ?? null,
    options,
  }
  server.memory = options.memory ?? create_pw_memory({ shim: options.shim ?? service.transport?.shim })
  const serverState = service.state?.server ?? {}
  const coreProps = {
    'core.name': 'pipewire-0',
    'core.version': VERSION,
    'core.daemon': 'true',
    'context.user-name': serverState.user ?? 'user',
    'context.host-name': serverState.host ?? 'localhost',
    'default.clock.rate': String(server.config.sample_rate ?? 48000),
    'default.clock.quantum': '1024',
  }
  const coreGlobal = add_global(server, {
    type: PW_TYPE_INTERFACE_Core,
    version: PW_VERSION_CORE,
    permissions: PW_PERM_ALL,
    props: coreProps,
    object: null,
    kind: 'core',
    broadcast: false,
  })
  server.core = {
    global: coreGlobal,
    info: {
      id: coreGlobal.id,
      cookie: serverState.cookie ?? 0,
      user_name: serverState.user ?? 'user',
      host_name: serverState.host ?? 'localhost',
      version: VERSION,
      name: 'pipewire-0',
      change_mask: 1,
      props: coreProps,
    },
  }
  const modules = [
    ['libpipewire-module-protocol-native', 'Native protocol using unix sockets'],
    ['libpipewire-module-client-node', 'Allow clients to create and control remote nodes'],
    ['libpipewire-module-link-factory', 'Allow clients to create links'],
    ['libpipewire-module-metadata', 'Allow clients to create metadata store'],
  ]
  for (const [name, description] of modules) {
    const record = module_record(server, name, description)
    const global = add_global(server, {
      type: PW_TYPE_INTERFACE_Module,
      version: PW_VERSION_MODULE,
      permissions: PW_PERM_R | 0o010,
      props: record.props,
      object: record,
      kind: 'module',
      broadcast: false,
    })
    record.id = global.id
    server.modules.set(name, record)
  }
  const factories = [
    ['client-node', PW_TYPE_INTERFACE_ClientNode, PW_VERSION_CLIENT_NODE,
      'libpipewire-module-client-node', ''],
    ['link-factory', PW_TYPE_INTERFACE_Link, PW_VERSION_LINK,
      'libpipewire-module-link-factory', 'link.output.node link.output.port link.input.node link.input.port'],
    ['metadata', PW_TYPE_INTERFACE_Metadata, PW_VERSION_METADATA,
      'libpipewire-module-metadata', 'metadata.name metadata.values'],
  ]
  for (const [name, type, version, moduleName, usage] of factories) {
    const moduleRecord = server.modules.get(moduleName)
    const record = factory_record(server, name, type, version, moduleRecord?.id ?? 0, usage)
    const global = add_global(server, {
      type: PW_TYPE_INTERFACE_Factory,
      version: PW_VERSION_FACTORY,
      permissions: PW_PERM_R | 0o010,
      props: record.props,
      object: record,
      kind: 'factory',
      broadcast: false,
    })
    record.id = global.id
    server.factories.set(name, record)
  }
  server.metadata_default = register_metadata_object(server, 'default', {})
  server.next_mem_id = 0
  server.create_link = (options) => create_link({ server, ...options })
  await sync_engine_nodes(server)
  sync_default_metadata(server)
  return server
}

export const default_metadata_value = (server, key) => {
  const store = server.metadata_default?.store ?? null
  return store === null ? null : parse_default_name(store.get(0, key))
}

export { apply_metadata_defaults, the_error }
