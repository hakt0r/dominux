import {
  PW_LINK_CHANGE_MASK_ALL,
  PW_LINK_STATE_ACTIVE,
  PW_LINK_STATE_NEGOTIATING,
  PW_PERM_R,
  PW_PERM_X,
  PW_TYPE_INTERFACE_Link,
  PW_TYPE_INTERFACE_Metadata,
  PW_VERSION_LINK,
  PW_VERSION_METADATA,
} from './constants.js'
import { parse_json } from '../errors.js'
import { pw_error } from './errors.js'
import { add_global, bind_global, register_metadata_object } from './registry.js'
import { find_node, find_port, link_props_for } from './policy.js'
import { create_client_node } from './client_node.js'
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
    if (existing.output_port_id === outputPort.id && existing.input_port_id === inputPort.id) return existing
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
  for (const port of [outputPort, inputPort]) {
    if (port.links === undefined) port.links = new Set()
    port.links.add(link)
    port.linked_count = port.links.size
  }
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
    props: { 'factory.id': String(session.server.factories.get('link-factory')?.global?.id ?? 0) },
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
    const parsed = parse_json(props['metadata.values'])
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
  if (factory === null) return pw_error(`unknown factory name ${factoryName}`, -2)
  if (type !== undefined && type !== null && type !== '' && factory.type !== type) {
    return pw_error('wrong resource type/version', -22)
  }
  if (Number.isInteger(version) && version > factory.version) return pw_error('wrong resource type/version', -22)
  if (factoryName === 'link-factory') return create_link_from_factory(server, session, props, newId)
  if (factoryName === 'metadata') return create_metadata_from_factory(server, session, props, newId)
  if (factoryName === 'client-node') return create_client_node(server, session, props, newId, version)
  return pw_error(`factory ${factoryName} is not supported`, -38)
}
