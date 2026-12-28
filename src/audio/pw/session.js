// session — per-connection PipeWire native protocol framing, dispatch and output.

import {
  PW_CLIENT_EVENT_PERMISSIONS,
  PW_CLIENT_EVENT_INFO,
  PW_CLIENT_METHOD_ERROR,
  PW_CLIENT_METHOD_GET_PERMISSIONS,
  PW_CLIENT_METHOD_UPDATE_PERMISSIONS,
  PW_CLIENT_METHOD_UPDATE_PROPERTIES,
  PW_CORE_EVENT_BOUND_ID,
  PW_CORE_EVENT_BOUND_PROPS,
  PW_CORE_EVENT_DONE,
  PW_CORE_EVENT_INFO,
  PW_CORE_METHOD_CREATE_OBJECT,
  PW_CORE_METHOD_DESTROY,
  PW_CORE_METHOD_ERROR,
  PW_CORE_METHOD_GET_REGISTRY,
  PW_CORE_METHOD_HELLO,
  PW_CORE_METHOD_PONG,
  PW_CORE_METHOD_SYNC,
  PW_ID_ANY,
  PW_ID_CLIENT,
  PW_METADATA_METHOD_CLEAR,
  PW_METADATA_METHOD_SET_PROPERTY,
  PW_NODE_EVENT_PARAM,
  PW_NODE_METHOD_ENUM_PARAMS,
  PW_NODE_METHOD_SEND_COMMAND,
  PW_NODE_METHOD_SET_PARAM,
  PW_NODE_METHOD_SUBSCRIBE_PARAMS,
  PW_PERM_ALL,
  PW_PORT_EVENT_PARAM,
  PW_PORT_METHOD_ENUM_PARAMS,
  PW_PORT_METHOD_SUBSCRIBE_PARAMS,
  PW_REGISTRY_EVENT_GLOBAL,
  PW_REGISTRY_METHOD_BIND,
  PW_REGISTRY_METHOD_DESTROY,
  PW_TYPE_INTERFACE_Client,
  PW_TYPE_INTERFACE_ClientNode,
  PW_TYPE_INTERFACE_Node,
  PW_TYPE_INTERFACE_Port,
  PW_TYPE_INTERFACE_Registry,
  PW_VERSION_CLIENT,
  PW_VERSION_REGISTRY,
  SPA_NODE_COMMAND_Drain,
  SPA_NODE_COMMAND_Flush,
  SPA_NODE_COMMAND_Pause,
  SPA_NODE_COMMAND_Start,
  SPA_NODE_COMMAND_Suspend,
  SPA_PARAM_Format,
  SPA_PARAM_Props,
  SPA_TYPE_Array,
  PW_NODE_CHANGE_MASK_PROPS,
} from './constants.js'
import {
  encode_bound_id_event,
  encode_bound_props_event,
  encode_client_info,
  encode_core_info,
  encode_done_event,
  encode_global_event,
  encode_param_event,
  encode_permissions_event,
} from './info.js'
import { arg_dict, arg_int, arg_string, arg_value, message_args, send_core_error } from './args.js'
import { parse_pod, pod_bytes } from './pod.js'
import {
  add_global,
  add_resource,
  bind_global,
  broadcast_client_info,
  create_object,
  destroy_resource,
  unregister_global,
} from './server.js'
import { apply_metadata_defaults } from './policy.js'
import { parse_audio_format, parse_command_pod, parse_props_pod } from './spa_format.js'
import { enumerate_record_pods } from './objects.js'
import { handle_client_node_method } from './client_node.js'
import { create_reader, create_writer, PROTOCOL_VERSION } from './wire.js'

const the_error = (error) => error
const DEFAULT_MAX_OUTBOX = 256 * 1024

const client_props = (options, server) => ({
  'pipewire.protocol': 'protocol-native',
  'pipewire.sec.socket': 'pipewire-0',
  'pipewire.sec.pid': String(options.pid ?? 0),
  'pipewire.sec.uid': String(options.uid ?? 0),
  'pipewire.sec.gid': String(options.gid ?? 0),
  'core.name': `pipewire-${server.core?.info?.user_name ?? 'user'}-${options.pid ?? 0}`,
  ...(options.props ?? {}),
})

const parse_ids = (children) => {
  if (!Array.isArray(children) || children.length === 0) return []
  const first = children[0]
  if (first.type === SPA_TYPE_Array) {
    return (first.values ?? []).map((value) => Number(value)).filter(Number.isFinite)
  }
  if (children.length > 1) {
    const count = arg_int(first, -1)
    if (count >= 0 && children.length - 1 === count) {
      return children.slice(1).map((pod) => Number(arg_value(pod, 0))).filter(Number.isFinite)
    }
  }
  return children
    .map((pod) => Number(arg_value(pod, Number.NaN)))
    .filter((value) => Number.isFinite(value) && value >= 0)
}

const node_pods = (record, id, start, num) => {
  if (record !== null && record !== undefined && typeof record.enumerate_params === 'function') {
    return record.enumerate_params(id, start, num)
  }
  return enumerate_record_pods(record, id, start, num)
}

const notify_param_subscribers = (resource, id, param) => {
  const global = resource.global ?? null
  if (global === null || global === undefined) return
  const opcode = resource.type === PW_TYPE_INTERFACE_Port ? PW_PORT_EVENT_PARAM : PW_NODE_EVENT_PARAM
  const payload = encode_param_event({ seq: 0, id, index: 0, next: 1, param })
  for (const bound of [...global.resources]) {
    if (bound.subscriptions === undefined) continue
    if (!bound.subscriptions.has(id) && !bound.subscriptions.has(PW_ID_ANY)) continue
    bound.session.send(bound.id, opcode, payload)
  }
}

const apply_props_to_node = async (server, node, props) => {
  const engine = server.engine ?? null
  if (engine === null || node === null || node === undefined) return
  const id = node.endpoint?.engine_id ?? node.endpoint?.id ?? node.engine_stream_id ?? null
  if (!Number.isInteger(id)) return
  const values = props.channelVolumes ?? props.volume
  if (values !== undefined && typeof engine.set_volume === 'function') {
    await Promise.resolve().then(() => engine.set_volume(id, values)).catch(the_error)
  }
  if (typeof props.mute === 'boolean' && typeof engine.set_mute === 'function') {
    await Promise.resolve().then(() => engine.set_mute(id, props.mute)).catch(the_error)
  }
}

const handle_set_param = async (session, resource, args) => {
  const node = resource.object
  const id = arg_int(args[0], 0)
  const paramPod = parse_pod(pod_bytes(args[2]))
  if (id === SPA_PARAM_Props && !(paramPod instanceof Error)) {
    const props = parse_props_pod(paramPod)
    if (!(props instanceof Error)) {
      if (node.endpoint !== undefined) {
        if (Array.isArray(props.channelVolumes)) node.endpoint.volume = [...props.channelVolumes]
        else if (typeof props.volume === 'number') {
          node.endpoint.volume = Array.from({ length: node.channels ?? 2 }, () => props.volume)
        }
        if (typeof props.mute === 'boolean') node.endpoint.mute = props.mute
      }
      await apply_props_to_node(session.server, node, props)
    }
  }
  if (id === SPA_PARAM_Format) {
    const format = parse_audio_format(args[2])
    if (!(format instanceof Error)) {
      node.format = format.format
      node.channels = format.channels
      node.format_info = format
    }
  }
  notify_param_subscribers(resource, id, args[2])
  if (node.endpoint !== undefined) {
    node.change_mask = PW_NODE_CHANGE_MASK_PROPS
  }
  return null
}

const handle_node_method = async (session, resource, frame, args) => {
  const node = resource.object
  if (frame.opcode === PW_NODE_METHOD_SUBSCRIBE_PARAMS) {
    for (const id of parse_ids(args)) resource.subscriptions.add(id)
    return null
  }
  if (frame.opcode === PW_NODE_METHOD_ENUM_PARAMS) {
    const seq = arg_int(args[0], 0)
    const id = arg_int(args[1], PW_ID_ANY)
    const start = arg_int(args[2], 0)
    const num = arg_int(args[3], 0xffffffff)
    for (const entry of node_pods(node, id, start, num)) {
      resource.session.send(resource.id, PW_NODE_EVENT_PARAM, encode_param_event({ ...entry, seq }))
    }
    return null
  }
  if (frame.opcode === PW_NODE_METHOD_SET_PARAM) return handle_set_param(session, resource, args)
  if (frame.opcode === PW_NODE_METHOD_SEND_COMMAND) return handle_command(session, node, args)
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown node method ${frame.opcode}`))
}

const handle_command = async (session, node, args) => {
  const pod = parse_command_pod(args[0])
  if (pod instanceof Error) return null
  const engine = session.server.engine ?? null
  const id = node?.endpoint?.id ?? node?.engine_stream_id ?? null
  if (engine === null || !Number.isInteger(id) || typeof engine.suspend !== 'function') return null
  if (pod === SPA_NODE_COMMAND_Suspend) await Promise.resolve().then(() => engine.suspend(id, true)).catch(the_error)
  if (pod === SPA_NODE_COMMAND_Start || pod === SPA_NODE_COMMAND_Pause || pod === SPA_NODE_COMMAND_Flush ||
    pod === SPA_NODE_COMMAND_Drain) {
    const name = pod === SPA_NODE_COMMAND_Start || pod === SPA_NODE_COMMAND_Pause ? 'stream_cork'
      : pod === SPA_NODE_COMMAND_Flush ? 'stream_flush' : 'stream_drain'
    if (typeof engine[name] === 'function') {
      const value = pod === SPA_NODE_COMMAND_Pause
      await Promise.resolve().then(() => engine[name](id, value)).catch(the_error)
    }
  }
  return null
}

const handle_port_method = (session, resource, frame, args) => {
  if (frame.opcode === PW_PORT_METHOD_SUBSCRIBE_PARAMS) {
    for (const id of parse_ids(args)) resource.subscriptions.add(id)
    return null
  }
  if (frame.opcode === PW_PORT_METHOD_ENUM_PARAMS) {
    const seq = arg_int(args[0], 0)
    const id = arg_int(args[1], PW_ID_ANY)
    const start = arg_int(args[2], 0)
    const num = arg_int(args[3], 0xffffffff)
    for (const entry of node_pods(resource.object, id, start, num)) {
      resource.session.send(resource.id, PW_PORT_EVENT_PARAM, encode_param_event({ ...entry, seq }))
    }
    return null
  }
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown port method ${frame.opcode}`))
}

const handle_metadata_method = async (session, resource, frame, args) => {
  const record = resource.object
  if (record === null || record === undefined || record.store === null) return null
  if (frame.opcode === PW_METADATA_METHOD_SET_PROPERTY) {
    const subject = arg_int(args[0], 0)
    const key = arg_string(args[1])
    const type = arg_string(args[2])
    const value = arg_string(args[3])
    if (key === null) record.store.clear_subject(subject)
    else record.store.set(subject, key, type, value)
    await apply_metadata_defaults(session.server, subject, key, value)
    return null
  }
  if (frame.opcode === PW_METADATA_METHOD_CLEAR) {
    record.store.clear()
    return null
  }
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown metadata method ${frame.opcode}`))
}

const handle_client_method = (session, resource, frame, args) => {
  if (frame.opcode === PW_CLIENT_METHOD_UPDATE_PROPERTIES) {
    const props = arg_dict(args[0])
    Object.assign(session.client.props, props)
    broadcast_client_info(session)
    return null
  }
  if (frame.opcode === PW_CLIENT_METHOD_GET_PERMISSIONS) {
    const index = arg_int(args[0], 0)
    const num = arg_int(args[1], 0xffffffff)
    const entries = []
    let at = 0
    for (const global of session.server.globals.values()) {
      if (at >= index && entries.length < num) entries.push({ id: global.id, permissions: global.permissions ?? PW_PERM_ALL })
      at += 1
    }
    session.send(resource.id, PW_CLIENT_EVENT_PERMISSIONS, encode_permissions_event(index, entries))
    return null
  }
  if (frame.opcode === PW_CLIENT_METHOD_UPDATE_PERMISSIONS) return null
  if (frame.opcode === PW_CLIENT_METHOD_ERROR) return null
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown client method ${frame.opcode}`))
}

const bind_client_resource = (session) => {
  let resource = session.resources.get(PW_ID_CLIENT) ?? null
  if (resource === null) {
    resource = add_resource(session, PW_ID_CLIENT, PW_TYPE_INTERFACE_Client, session.client.global, session.client,
      PW_VERSION_CLIENT, PW_PERM_ALL)
  }
  const props = session.client.props ?? {}
  if (session.coreVersion >= 4) {
    session.send(0, PW_CORE_EVENT_BOUND_PROPS, encode_bound_props_event(PW_ID_CLIENT, session.client.id, props))
  } else {
    session.send(0, PW_CORE_EVENT_BOUND_ID, encode_bound_id_event(PW_ID_CLIENT, session.client.id))
  }
  session.send(PW_ID_CLIENT, PW_CLIENT_EVENT_INFO, encode_client_info(session.client))
  return resource
}

const core_hello = (session, args) => {
  session.coreVersion = Math.max(0, Math.min(4, arg_int(args[0], 4)))
  session.send(0, PW_CORE_EVENT_INFO, encode_core_info(session.server.core.info))
  bind_client_resource(session)
  return null
}

const core_get_registry = (session, args) => {
  const version = arg_int(args[0], PW_VERSION_REGISTRY)
  const newId = arg_int(args[1], -1)
  if (newId < 0) return send_core_error(session, 0, 0, new Error('pw: get_registry missing new id'))
  const resource = add_resource(session, newId, PW_TYPE_INTERFACE_Registry, null, null, version, PW_PERM_ALL)
  for (const global of session.server.globals.values()) {
    session.send(resource.id, PW_REGISTRY_EVENT_GLOBAL, encode_global_event(global))
  }
  return null
}

const core_create_object = async (session, frame, args) => {
  const factoryName = arg_string(args[0]) ?? ''
  const type = arg_string(args[1]) ?? ''
  const version = arg_int(args[2], 0)
  const props = arg_dict(args[3])
  const newId = arg_int(args[4], -1)
  if (newId < 0) return send_core_error(session, frame.id, frame.seq, new Error('pw: create_object missing new id'))
  const result = await create_object(session.server, session, factoryName, type, version, props, newId)
  if (result instanceof Error) return send_core_error(session, frame.id, frame.seq, result)
  return result
}

const handle_core = async (session, frame, args) => {
  if (frame.opcode === PW_CORE_METHOD_HELLO) return core_hello(session, args)
  if (frame.opcode === PW_CORE_METHOD_SYNC) {
    session.send(0, PW_CORE_EVENT_DONE, encode_done_event(arg_int(args[0], 0), arg_int(args[1], 0)))
    return null
  }
  if (frame.opcode === PW_CORE_METHOD_PONG) return null
  if (frame.opcode === PW_CORE_METHOD_ERROR) {
    session.server.log(`pw: client error: ${arg_string(args[3]) ?? ''}`)
    return null
  }
  if (frame.opcode === PW_CORE_METHOD_GET_REGISTRY) return core_get_registry(session, args)
  if (frame.opcode === PW_CORE_METHOD_CREATE_OBJECT) return core_create_object(session, frame, args)
  if (frame.opcode === PW_CORE_METHOD_DESTROY) {
    const id = arg_int(args[0], -1)
    const resource = session.resources.get(id) ?? null
    const error = destroy_resource(session, id)
    if (error instanceof Error) return send_core_error(session, frame.id, frame.seq, error)
    if (resource?.kind === 'client-node' && resource.object?.destroy_promise instanceof Promise) {
      await resource.object.destroy_promise
    }
    return null
  }
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown core method ${frame.opcode}`))
}

const handle_registry = (session, frame, args) => {
  if (frame.opcode === PW_REGISTRY_METHOD_BIND) {
    const globalId = arg_int(args[0], -1)
    const type = arg_string(args[1]) ?? ''
    const version = arg_int(args[2], 0)
    const newId = arg_int(args[3], -1)
    const result = bind_global(session, newId, globalId, type, version)
    if (result instanceof Error) return send_core_error(session, frame.id, frame.seq, result)
    return result
  }
  if (frame.opcode === PW_REGISTRY_METHOD_DESTROY) {
    const globalId = arg_int(args[0], -1)
    if (!session.server.globals.has(globalId)) {
      return send_core_error(session, frame.id, frame.seq, Object.assign(new Error(`no global ${globalId}`), { code: -2 }))
    }
    unregister_global(session.server, globalId)
    return null
  }
  return send_core_error(session, frame.id, frame.seq, new Error(`pw: unknown registry method ${frame.opcode}`))
}

const handle_resource = async (session, resource, frame, args) => {
  if (resource.type === PW_TYPE_INTERFACE_Registry) return handle_registry(session, frame, args)
  if (resource.type === PW_TYPE_INTERFACE_Client) return handle_client_method(session, resource, frame, args)
  if (resource.type === PW_TYPE_INTERFACE_Node) return handle_node_method(session, resource, frame, args)
  if (resource.type === PW_TYPE_INTERFACE_Port) return handle_port_method(session, resource, frame, args)
  if (resource.type === PW_TYPE_INTERFACE_ClientNode) {
    return handle_client_node_method(session.server, session, resource, frame, args)
  }
  if (resource.kind === 'metadata') return handle_metadata_method(session, resource, frame, args)
  if (frame.opcode === 0) return null
  return send_core_error(session, frame.id, frame.seq,
    new Error(`pw: no method ${frame.opcode} on ${resource.type}`))
}

const dispatch_frame = async (session, frame) => {
  const args = message_args(frame.payload)
  if (args instanceof Error) return send_core_error(session, frame.id, frame.seq, args)
  if (frame.id === 0) return handle_core(session, frame, args)
  const resource = session.resources.get(frame.id) ?? null
  if (resource === null) {
    return send_core_error(session, frame.id, frame.seq,
      Object.assign(new Error(`pw: unknown resource ${frame.id}`), { code: -2 }))
  }
  return handle_resource(session, resource, frame, args)
}

export const create_pw_session = (server, options = {}) => {
  const max_outbox = Number.isInteger(options.max_outbox) && options.max_outbox > 0
    ? options.max_outbox
    : DEFAULT_MAX_OUTBOX
  const reader = create_reader()
  const writer = create_writer({ version: PROTOCOL_VERSION })
  let outbuf = { bytes: new Uint8Array(0), ancillaries: [] }
  const session = {
    server,
    conn: options.conn ?? null,
    peer_uid: options.peer_uid ?? null,
    resources: new Map(),
    client: null,
    coreVersion: PROTOCOL_VERSION,
    phase: 'ready',
    closed: false,
    closing: false,
    overflowed: false,
    close_reason: null,
    max_outbox,
  }

  const client = { kind: 'client', props: client_props(options, server), change_mask: 1, session }
  add_global(server, {
    type: PW_TYPE_INTERFACE_Client,
    version: PW_VERSION_CLIENT,
    permissions: PW_PERM_ALL,
    props: client.props,
    object: client,
    kind: 'client',
  })
  session.client = client
  server.sessions.push(session)

  const pending_bytes = () => writer.pending_bytes() + outbuf.bytes.length

  const enforce_limit = () => {
    if (pending_bytes() <= max_outbox) return null
    session.overflowed = true
    session.closing = true
    session.close_reason = new Error('pw: client output queue overflow')
    return session.close_reason
  }

  const send = (id, opcode, payload, fds = []) => {
    if (session.closed || session.overflowed) return session.close_reason ?? new Error('pw: session closed')
    const bytes = payload instanceof Uint8Array ? payload : pod_bytes(payload)
    const failure = writer.write_message({ id, opcode, payload: bytes, fds })
    if (failure instanceof Error) return failure
    return enforce_limit()
  }

  const close_now = (reason) => {
    session.closed = true
    session.closing = true
    session.close_reason = reason instanceof Error ? reason : new Error(String(reason ?? 'pw: closed'))
    return { ok: false, close: true, error: session.close_reason }
  }

  const feed = async (bytes, fds = []) => {
    if (session.closed) return { ok: false, close: true, error: session.close_reason }
    const fed = reader.feed(bytes, fds)
    if (fed instanceof Error) return close_now(fed)
    let frames = 0
    for (;;) {
      const next = reader.next()
      if (!next.ok) {
        if (next.partial) break
        return close_now(next.error)
      }
      const frame = next.value
      frames += 1
      writer.set_version(frame.version ?? PROTOCOL_VERSION)
      try {
        await dispatch_frame(session, frame)
      } catch (error) {
        send_core_error(session, frame.id, frame.seq, error)
      }
      if (session.closed || session.overflowed) break
    }
    return { ok: true, frames, closing: session.closing, pending_bytes: pending_bytes() }
  }

  const flush = async (transport, handle, limit) => {
    if (outbuf.bytes.length === 0) {
      const chunk = writer.drain(limit)
      if (chunk instanceof Error) return chunk
      outbuf = { bytes: chunk.bytes, ancillaries: chunk.ancillaries }
    }
    if (outbuf.bytes.length === 0) return 0
    const result = await Promise.resolve()
      .then(() => transport.write(handle, outbuf.bytes, outbuf.ancillaries))
      .catch(the_error)
    if (result instanceof Error) return result
    if (!Number.isInteger(result) || result < 0) return new Error('pw: invalid transport write result')
    if (result === 0) return 0
    const written = Math.min(result, outbuf.bytes.length)
    outbuf = {
      bytes: outbuf.bytes.slice(written),
      ancillaries: outbuf.ancillaries
        .filter((entry) => entry.offset >= written)
        .map((entry) => ({ offset: entry.offset - written, fds: entry.fds })),
    }
    return written
  }

  Object.assign(session, { send, pending_bytes, feed, flush, close_now })
  return session
}

export { dispatch_frame }
