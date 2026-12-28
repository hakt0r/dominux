import { attempt } from '../../async.js'
import { VERSION } from '../../version.js'
import {
  PW_FACTORY_CHANGE_MASK_PROPS,
  PW_MODULE_CHANGE_MASK_PROPS,
  PW_PERM_ALL,
  PW_PERM_R,
  PW_TYPE_INTERFACE_ClientNode,
  PW_TYPE_INTERFACE_Core,
  PW_TYPE_INTERFACE_Factory,
  PW_TYPE_INTERFACE_Link,
  PW_TYPE_INTERFACE_Metadata,
  PW_TYPE_INTERFACE_Module,
  PW_VERSION_CLIENT_NODE,
  PW_VERSION_CORE,
  PW_VERSION_FACTORY,
  PW_VERSION_LINK,
  PW_VERSION_METADATA,
  PW_VERSION_MODULE,
} from './constants.js'
import { create_pw_memory } from './mem.js'
import { parse_default_name } from './metadata.js'
import {
  add_global,
  broadcast_registry_global_remove,
  detach_resource,
  register_metadata_object,
  register_node,
  sync_engine_nodes,
  unregister_global,
} from './registry.js'
import { create_link } from './factories.js'
import { sync_default_metadata } from './policy.js'
import { destroy_client_nodes_for_session, tick_client_nodes } from './client_node.js'
const module_record = (name, description) => ({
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
const factory_record = (name, type, version, moduleId, usage) => ({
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
export const disconnect = async (server, session) => {
  const index = server.sessions.indexOf(session)
  if (index >= 0) server.sessions.splice(index, 1)
  await attempt(() => destroy_client_nodes_for_session(server, session))
  for (const link of [...server.links.values()]) {
    if (link.owner === session && link.linger !== true) unregister_global(server, link.id)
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
export const tick = async (server, counts = {}) => {
  sync_engine_nodes(server)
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
  register_modules(server)
  register_factories(server)
  server.metadata_default = register_metadata_object(server, 'default', {})
  server.next_mem_id = 0
  server.create_link = (linkOptions) => create_link({ server, ...linkOptions })
  sync_engine_nodes(server)
  sync_default_metadata(server)
  return server
}
const register_modules = (server) => {
  const modules = [
    ['libpipewire-module-protocol-native', 'Native protocol using unix sockets'],
    ['libpipewire-module-client-node', 'Allow clients to create and control remote nodes'],
    ['libpipewire-module-link-factory', 'Allow clients to create links'],
    ['libpipewire-module-metadata', 'Allow clients to create metadata store'],
  ]
  for (const [name, description] of modules) {
    const record = module_record(name, description)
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
}
const register_factories = (server) => {
  const factories = [
    ['client-node', PW_TYPE_INTERFACE_ClientNode, PW_VERSION_CLIENT_NODE, 'libpipewire-module-client-node', ''],
    [
      'link-factory',
      PW_TYPE_INTERFACE_Link,
      PW_VERSION_LINK,
      'libpipewire-module-link-factory',
      'link.output.node link.output.port link.input.node link.input.port',
    ],
    [
      'metadata',
      PW_TYPE_INTERFACE_Metadata,
      PW_VERSION_METADATA,
      'libpipewire-module-metadata',
      'metadata.name metadata.values',
    ],
  ]
  for (const [name, type, version, moduleName, usage] of factories) {
    const record = factory_record(name, type, version, server.modules.get(moduleName)?.id ?? 0, usage)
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
}
export const default_metadata_value = (server, key) => {
  const store = server.metadata_default?.store ?? null
  return store === null ? null : parse_default_name(store.get(0, key))
}
