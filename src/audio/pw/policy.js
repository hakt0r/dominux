// policy — simple internal autoconnect and default-node metadata policy.

import {
  PW_KEY_LINK_INPUT_NODE,
  PW_KEY_LINK_INPUT_PORT,
  PW_KEY_LINK_OUTPUT_NODE,
  PW_KEY_LINK_OUTPUT_PORT,
  PW_KEY_NODE_AUTOCONNECT,
  PW_KEY_NODE_TARGET,
  PW_KEY_TARGET_OBJECT,
  PW_LINK_STATE_ACTIVE,
  PW_METADATA_DEFAULT_KEYS,
  PW_NODE_STATE_IDLE,
} from './constants.js'
import { parse_default_name } from './metadata.js'

const the_error = (error) => error
const as_text = (value) => (value === undefined || value === null ? null : String(value))
const node_name = (node) => String(node?.props?.['node.name'] ?? '')
const media_class = (node) => String(node?.props?.['media.class'] ?? '')
const node_is_sink = (node) => media_class(node) === 'Audio/Sink' || node?.endpoint_kind === 'sink'
const node_is_source = (node) => media_class(node) === 'Audio/Source' || node?.endpoint_kind === 'source'
const node_is_stream_output = (node) =>
  media_class(node).startsWith('Stream/Output') || (node?.kind === 'client' && node_direction(node) === 'output')
const node_is_stream_input = (node) =>
  media_class(node).startsWith('Stream/Input') || (node?.kind === 'client' && node_direction(node) === 'input')

const node_direction = (node) => {
  const ports = Array.isArray(node?.ports) ? node.ports : []
  if (ports.some((port) => port.direction === 1)) return 'output'
  if (ports.some((port) => port.direction === 0)) return 'input'
  const klass = media_class(node)
  if (klass.includes('Sink')) return 'input'
  if (klass.includes('Source')) return 'output'
  return null
}

export const find_node = (server, reference) => {
  if (reference === null || reference === undefined || reference === '') return null
  const text = String(reference)
  if (/^\d+$/.test(text)) {
    const node = server.nodes.get(Number(text)) ?? null
    if (node !== null) return node
  }
  for (const node of server.nodes.values()) {
    const props = node.props ?? {}
    if (node_name(node) === text) return node
    if (as_text(props['node.nick']) === text) return node
    if (as_text(props['node.description']) === text) return node
    if (as_text(props['object.path']) === text) return node
    if (as_text(props['object.serial']) === text) return node
  }
  return null
}

export const find_port = (server, node, direction, reference) => {
  if (reference !== null && reference !== undefined && reference !== '') {
    const text = String(reference)
    if (/^\d+$/.test(text)) {
      const byGlobal = server.ports.get(Number(text)) ?? null
      if (byGlobal !== null && byGlobal.direction === direction &&
        (node === null || byGlobal.nodeId === node.id)) return byGlobal
    }
    const candidates = node === null
      ? [...server.ports.values()]
      : [...server.ports.values()].filter((port) => port.nodeId === node.id)
    for (const port of candidates) {
      if (port.direction !== direction) continue
      if (port.name === text) return port
      if (as_text(port.props['port.alias']) === text) return port
      if (as_text(port.props['object.path']) === text) return port
    }
    if (node !== null && /^\d+$/.test(text)) {
      const local = [...server.ports.values()].find((port) =>
        port.nodeId === node.id && port.direction === direction && port.portId === Number(text))
      if (local !== undefined) return local
    }
    return null
  }
  if (node === null) return null
  const port = [...server.ports.values()].find((port) =>
    port.nodeId === node.id && port.direction === direction)
  return port ?? null
}

const port_base_name = (name) => {
  const text = String(name ?? '')
  const cut = text.lastIndexOf('_')
  return cut < 0 ? text : text.slice(cut + 1)
}

const matching_port = (server, node, direction, channel, fallbackIndex) => {
  const ports = [...server.ports.values()].filter((port) => port.nodeId === node.id && port.direction === direction)
  if (channel !== null && channel !== undefined) {
    const direct = ports.find((port) => port.channel === channel)
    if (direct !== undefined) return direct
    const byName = ports.find((port) => port_base_name(port.name) === channel)
    if (byName !== undefined) return byName
  }
  return ports.find((port) => port.portId === fallbackIndex) ?? null
}

export const default_node = (server, kind) => {
  const store = server.metadata_default?.store ?? null
  const key = kind === 'source'
    ? PW_METADATA_DEFAULT_KEYS.source
    : PW_METADATA_DEFAULT_KEYS.sink
  const wanted = store === null ? null : parse_default_name(store.get(0, key))
  const matches = (node) => (kind === 'source' ? node_is_source(node) : node_is_sink(node))
  if (wanted !== null) {
    const monitor = wanted.endsWith('.monitor')
    const base = monitor ? wanted.slice(0, -'.monitor'.length) : wanted
    if (monitor) {
      const sink = find_node(server, base)
      if (sink !== null && node_is_sink(sink)) return sink
    }
    const node = find_node(server, wanted)
    if (node !== null && matches(node)) return node
  }
  for (const node of server.nodes.values()) {
    if (matches(node)) return node
  }
  return null
}

const explicit_target = (server, props) => {
  const ref = as_text(props?.[PW_KEY_TARGET_OBJECT]) ?? as_text(props?.[PW_KEY_NODE_TARGET])
  return ref === null || ref === '' ? null : find_node(server, ref)
}

const target_for = (server, node, direction) => {
  const explicit = explicit_target(server, node.props)
  if (explicit !== null) return explicit
  if (direction === 'output') return default_node(server, 'sink')
  const store = server.metadata_default?.store ?? null
  const sourceName = store === null ? null : parse_default_name(store.get(0, PW_METADATA_DEFAULT_KEYS.source))
  if (sourceName !== null && sourceName.endsWith('.monitor')) {
    const sink = find_node(server, sourceName.slice(0, -'.monitor'.length))
    if (sink !== null) return sink
  }
  return default_node(server, 'source')
}

const target_ports = (server, target, direction, monitor) => {
  if (direction === 'playback') {
    if (monitor) return [...server.ports.values()].filter((port) => port.nodeId === target.id && port.monitor)
    return [...server.ports.values()].filter((port) => port.nodeId === target.id && port.direction === 0)
  }
  return [...server.ports.values()].filter((port) => port.nodeId === target.id && port.direction === 1 && !port.monitor)
}

export const autoconnect_node = async (server, node, options = {}) => {
  if (node === null || node === undefined || node.kind !== 'client') return []
  if (String(node.props?.[PW_KEY_NODE_AUTOCONNECT] ?? 'true') === 'false') return []
  const direction = node_direction(node)
  if (direction === null) return []
  if (direction === 'output' && !node_is_stream_output(node) && !media_class(node).startsWith('Stream/Output')) return []
  if (direction === 'input' && !node_is_stream_input(node) && !media_class(node).startsWith('Stream/Input')) return []
  const target = target_for(server, node, direction)
  if (target === null || target.id === node.id) return []
  const store = server.metadata_default?.store ?? null
  const sourceName = store === null ? null : parse_default_name(store.get(0, PW_METADATA_DEFAULT_KEYS.source))
  const monitor = direction === 'input' && sourceName !== null && sourceName.endsWith('.monitor')
  const node_ports = [...server.ports.values()]
    .filter((port) => port.nodeId === node.id && port.direction === (direction === 'output' ? 1 : 0))
    .sort((left, right) => left.portId - right.portId)
  const targets = target_ports(server, target, direction === 'output' ? 'playback' : 'capture', monitor)
  const links = []
  for (let index = 0; index < node_ports.length; index += 1) {
    const port = node_ports[index]
    const peer = matching_port(server, target, targets[0]?.direction ?? (direction === 'output' ? 0 : 1),
      port.channel, index)
    if (peer === null) continue
    const outputPort = direction === 'output' ? port : peer
    const inputPort = direction === 'output' ? peer : port
    const created = await server.create_link({
      outputPort,
      inputPort,
      owner: options.owner ?? null,
      linger: false,
      props: { 'pw.policy': 'autoconnect' },
    })
    if (!(created instanceof Error)) links.push(created)
  }
  return links
}

export const link_props_for = (link) => ({
  [PW_KEY_LINK_OUTPUT_NODE]: String(link.output_node_id),
  [PW_KEY_LINK_OUTPUT_PORT]: String(link.output_port_id),
  [PW_KEY_LINK_INPUT_NODE]: String(link.input_node_id),
  [PW_KEY_LINK_INPUT_PORT]: String(link.input_port_id),
})

export const mark_link_active = (link) => {
  link.state = PW_LINK_STATE_ACTIVE
  link.error = null
  link.change_mask = 0x7
  return link
}

export const node_idle = (node) => {
  if (node.state !== PW_NODE_STATE_IDLE) {
    node.state = PW_NODE_STATE_IDLE
    node.change_mask = 0x4
  }
}

export const sync_default_metadata = (server) => {
  const store = server.metadata_default?.store ?? null
  if (store === null) return false
  const state = server.state
  const sink = state?.server?.default_sink ?? null
  const source = state?.server?.default_source ?? null
  let changed = false
  const apply = (key, value) => {
    if (value === null || value === undefined || value === '') return
    const existing = parse_default_name(store.get(0, key))
    if (existing === value) return
    if (store.set_json(0, key, { name: value })) changed = true
  }
  apply(PW_METADATA_DEFAULT_KEYS.sink, sink)
  apply(PW_METADATA_DEFAULT_KEYS.configuredSink, sink)
  apply(PW_METADATA_DEFAULT_KEYS.source, source)
  apply(PW_METADATA_DEFAULT_KEYS.configuredSource, source)
  return changed
}

export const apply_metadata_defaults = async (server, subject, key, value) => {
  if (subject !== 0 || typeof key !== 'string') return false
  if (key !== PW_METADATA_DEFAULT_KEYS.sink && key !== PW_METADATA_DEFAULT_KEYS.source) return false
  const name = parse_default_name(value)
  if (name === null) return false
  const source = key === PW_METADATA_DEFAULT_KEYS.source
  if (server.state?.server !== undefined) {
    if (source) server.state.server.default_source = name
    else server.state.server.default_sink = name
  }
  if (typeof server.engine?.set_default === 'function') {
    await Promise.resolve().then(() => server.engine.set_default(name, source)).catch(the_error)
  }
  return true
}
