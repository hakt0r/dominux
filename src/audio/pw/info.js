import {
  PW_CLIENT_CHANGE_MASK_ALL,
  PW_CORE_CHANGE_MASK_ALL,
  PW_CORE_EVENT_BOUND_ID,
  PW_CORE_EVENT_BOUND_PROPS,
  PW_FACTORY_CHANGE_MASK_ALL,
  PW_LINK_CHANGE_MASK_ALL,
  PW_LINK_STATE_INIT,
  PW_MODULE_CHANGE_MASK_ALL,
  PW_NODE_CHANGE_MASK_ALL,
  PW_NODE_STATE_IDLE,
  PW_PORT_CHANGE_MASK_ALL,
} from './constants.js'
import {
  dict_pod,
  fd_pod,
  id_pod,
  int_pod,
  long_pod,
  none_pod,
  params_pod,
  pod_bytes,
  string_pod,
  struct_pod,
} from './pod.js'
const embedded_pod = (value) => {
  if (value === null || value === undefined) return none_pod()
  if (value instanceof Uint8Array) return value
  return pod_bytes(value)
}
const port_counts = (node) => {
  const ports = Array.isArray(node.ports) ? node.ports : []
  let inputs = 0
  let outputs = 0
  for (const port of ports) {
    if (port.direction === 0) inputs += 1
    else outputs += 1
  }
  return { inputs, outputs }
}
export const encode_core_info = (info) =>
  struct_pod([
    int_pod(info.id ?? 0),
    int_pod(info.cookie ?? 0),
    string_pod(info.user_name ?? ''),
    string_pod(info.host_name ?? ''),
    string_pod(info.version ?? ''),
    string_pod(info.name ?? 'pipewire-0'),
    long_pod(info.change_mask ?? PW_CORE_CHANGE_MASK_ALL),
    dict_pod(info.props ?? {}),
  ])
export const encode_client_info = (info) =>
  struct_pod([
    int_pod(info.id ?? 0),
    long_pod(info.change_mask ?? PW_CLIENT_CHANGE_MASK_ALL),
    dict_pod(info.props ?? {}),
  ])
export const encode_module_info = (info) =>
  struct_pod([
    int_pod(info.id ?? 0),
    string_pod(info.name ?? ''),
    string_pod(info.filename ?? null),
    string_pod(info.args ?? null),
    long_pod(info.change_mask ?? PW_MODULE_CHANGE_MASK_ALL),
    dict_pod(info.props ?? {}),
  ])
export const encode_factory_info = (info) =>
  struct_pod([
    int_pod(info.id ?? 0),
    string_pod(info.name ?? ''),
    string_pod(info.type ?? ''),
    int_pod(info.version ?? 0),
    long_pod(info.change_mask ?? PW_FACTORY_CHANGE_MASK_ALL),
    dict_pod(info.props ?? {}),
  ])
export const encode_node_info = (node) => {
  const counts = port_counts(node)
  const n_inputs = Number.isInteger(node.n_input_ports) ? node.n_input_ports : counts.inputs
  const n_outputs = Number.isInteger(node.n_output_ports) ? node.n_output_ports : counts.outputs
  return struct_pod([
    int_pod(node.id ?? 0),
    int_pod(node.max_input_ports ?? 64),
    int_pod(node.max_output_ports ?? 64),
    long_pod(node.change_mask ?? PW_NODE_CHANGE_MASK_ALL),
    int_pod(n_inputs),
    int_pod(n_outputs),
    id_pod((node.state ?? PW_NODE_STATE_IDLE) >>> 0),
    string_pod(node.error ?? null),
    dict_pod(node.props ?? {}),
    params_pod(node.params ?? []),
  ])
}
export const encode_port_info = (port) =>
  struct_pod([
    int_pod(port.id ?? 0),
    int_pod(port.direction ?? 0),
    long_pod(port.change_mask ?? PW_PORT_CHANGE_MASK_ALL),
    dict_pod(port.props ?? {}),
    params_pod(port.params ?? []),
  ])
export const encode_link_info = (link) =>
  struct_pod([
    int_pod(link.id ?? 0),
    int_pod(link.output_node_id ?? 0),
    int_pod(link.output_port_id ?? 0),
    int_pod(link.input_node_id ?? 0),
    int_pod(link.input_port_id ?? 0),
    long_pod(link.change_mask ?? PW_LINK_CHANGE_MASK_ALL),
    int_pod(link.state ?? PW_LINK_STATE_INIT),
    string_pod(link.error ?? null),
    embedded_pod(link.format ?? null),
    dict_pod(link.props ?? {}),
  ])
export const encode_param_event = (event) =>
  struct_pod([
    int_pod(event.seq ?? 0),
    id_pod(event.id ?? 0),
    int_pod(event.index ?? 0),
    int_pod(event.next ?? 0),
    embedded_pod(event.param ?? null),
  ])
export const encode_global_event = (global) =>
  struct_pod([
    int_pod(global.id),
    int_pod(global.permissions ?? 0),
    string_pod(global.type),
    int_pod(global.version ?? 0),
    dict_pod(global.props ?? {}),
  ])
export const encode_global_remove_event = (id) => struct_pod([int_pod(id)])
export const encode_bound_props_event = (id, globalId, props) =>
  struct_pod([int_pod(id), int_pod(globalId), dict_pod(props ?? {})])
export const encode_bound_id_event = (id, globalId) => struct_pod([int_pod(id), int_pod(globalId)])
export const encode_remove_id_event = (id) => struct_pod([int_pod(id)])
export const encode_add_mem_event = (id, type, fdIndex, flags) =>
  struct_pod([int_pod(id), id_pod(type), fd_pod(fdIndex), int_pod(flags)])
export const encode_done_event = (id, seq) => struct_pod([int_pod(id), int_pod(seq)])
export const encode_core_error_event = (id, seq, res, message) =>
  struct_pod([int_pod(id), int_pod(seq), int_pod(res), string_pod(message ?? '')])
export const encode_metadata_property = (event) =>
  struct_pod([
    int_pod(event.subject ?? 0),
    string_pod(event.key ?? null),
    string_pod(event.type ?? null),
    string_pod(event.value ?? null),
  ])
export const encode_permissions_event = (index, permissions) => {
  const inner = [int_pod(permissions.length)]
  for (const entry of permissions) inner.push(int_pod(entry.id), int_pod(entry.permissions))
  return struct_pod([int_pod(index), struct_pod(inner)])
}
export const send_bound_event = (session, resourceId, globalId, props) => {
  if (session.coreVersion >= 4) {
    return session.send(0, PW_CORE_EVENT_BOUND_PROPS, encode_bound_props_event(resourceId, globalId, props ?? {}))
  }
  session.send(0, PW_CORE_EVENT_BOUND_ID, encode_bound_id_event(resourceId, globalId))
  return null
}
