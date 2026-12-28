import {
  BT_ROLES,
  DEFAULT_POLICY,
  DEFAULT_SBC_CAPABILITIES,
  address_from_transport_path,
  endpoint_path,
  endpoint_properties,
  endpoint_record_name,
  node_kind,
  node_name,
  normalize_policy,
  parse_transport_reply,
  property_text,
  select_sbc_capabilities,
  select_sbc_properties,
  should_select_default,
  sound_record_request,
} from './bt_policy.js'

const the_error = (error) => error
const noop = () => {}
const BLUEZ = 'org.bluez'
const MEDIA_IFACE = 'org.bluez.Media1'
const TRANSPORT_IFACE = 'org.bluez.MediaTransport1'
const DEFAULT_ADAPTER = '/org/bluez/hci0'

const call_bus = (bus, request) => {
  if (bus === null || bus === undefined || typeof bus.call !== 'function') return Promise.resolve(new Error('audio: no Bluetooth D-Bus connection'))
  return Promise.resolve().then(() => bus.call(request)).catch(the_error)
}

const call_bus_fds = (bus, request) => {
  if (bus === null || bus === undefined) return Promise.resolve(new Error('audio: no Bluetooth D-Bus connection'))
  const method = typeof bus.call_with_fds === 'function' ? bus.call_with_fds : bus.call
  if (typeof method !== 'function') return Promise.resolve(new Error('audio: Bluetooth bus cannot call methods'))
  return Promise.resolve().then(() => method.call(bus, request)).catch(the_error)
}

const media_call = (bus, adapter, member, signature, body) =>
  call_bus(bus, { destination: BLUEZ, path: adapter, interface: MEDIA_IFACE, member, signature, body })

const register_one = (bus, adapter, role, base, capabilities) => {
  const path = endpoint_path(role, base)
  const properties = endpoint_properties(role, capabilities)
  return media_call(bus, adapter, 'RegisterEndpoint', 'oa{sv}', [path, properties])
    .then((reply) => {
      if (reply instanceof Error) return reply
      return { path, role, properties }
    })
}

const is_endpoint_not_present = (reply) => reply instanceof Error &&
  (/DoesNotExist|InvalidArguments|NotReady/.test(String(reply.name ?? '')) || /DoesNotExist/.test(String(reply.message ?? '')))

const volume_to_milli = (volume) => Math.round((Math.max(0, Math.min(127, Number(volume) || 0)) / 127) * 1000)

export const create_bt_a2dp = ({
  service = null,
  bus = null,
  adapter_path = DEFAULT_ADAPTER,
  endpoint_base = '/org/dominux/audio/a2dp',
  policy = null,
  capabilities = DEFAULT_SBC_CAPABILITIES,
  log = noop,
  close_fd = null,
} = {}) => {
  const endpoints = new Map()
  const transports = new Map()
  const nodes = new Map()
  const service_policy = service?.config?.bt_prefer_default === false ? 'none' : DEFAULT_POLICY
  const chosen_policy = normalize_policy(policy ?? service_policy)
  let attached_bus = bus
  let stopped = false

  const sync_service = async () => {
    if (service !== null && typeof service.rescan === 'function') {
      const result = await Promise.resolve().then(() => service.rescan()).catch(the_error)
      if (result instanceof Error) log(`bt audio rescan failed: ${result.message}`)
    }
  }

  const apply_default = async (name, source) => {
    if (service === null) return null
    if (typeof service.control === 'function') {
      const reply = await Promise.resolve()
        .then(() => service.control({ op: 'set_default', name, source }))
        .catch(the_error)
      if (reply instanceof Error) return reply
      if (reply !== null && reply !== undefined && reply.ok === false) return new Error(reply.error ?? 'audio: default failed')
      return null
    }
    const engine = service.engine ?? null
    const result = engine !== null && typeof engine.set_default === 'function'
      ? await Promise.resolve().then(() => engine.set_default(name, source)).catch(the_error)
      : null
    if (result instanceof Error) return result
    if (service.state?.server) {
      if (source) service.state.server.default_source = name
      else service.state.server.default_sink = name
    }
    return null
  }

  const route_node = async (role, name, prior = undefined) => {
    if (service === null) return null
    const source = role === 'sink'
    const slot = source ? 'default_source' : 'default_sink'
    const current = prior !== undefined ? prior : service.state?.server?.[slot]
    if (!should_select_default({ policy: chosen_policy, current: String(current ?? ''), candidate: name })) return null
    return apply_default(name, source)
  }

  const apply_node_volume = async (node, milli) => {
    if (service === null) return null
    if (typeof service.control === 'function') {
      const reply = await Promise.resolve()
        .then(() => service.control({ op: 'set_volume', kind: node.kind, name: node.name, linear: milli / 1000 }))
        .catch(the_error)
      if (reply instanceof Error) return reply
      if (reply !== null && reply !== undefined && reply.ok === false) return new Error(reply.error ?? 'audio: volume failed')
      return null
    }
    const engine = service.engine ?? null
    const id = node.engine_id
    if (engine === null || typeof engine.set_volume !== 'function' || id === null) return null
    const result = await Promise.resolve().then(() => engine.set_volume(id, milli / 1000, 2)).catch(the_error)
    return result instanceof Error ? result : null
  }

  const add_node = async (role, address, record = null) => {
    const engine = service?.engine ?? null
    if (engine === null || typeof engine.add_endpoint !== 'function') {
      return new Error('audio: engine cannot expose Bluetooth nodes')
    }
    const name = record?.nodeName ?? node_name(role, address)
    const existing = nodes.get(name)
    if (existing !== undefined) return existing
    const source_slot = role === 'sink'
    const prior_default = service?.state?.server?.[source_slot ? 'default_source' : 'default_sink']
    const request = sound_record_request({ ...(record ?? {}), direction: role === 'source' ? 'playback' : 'capture' }, address)
    const created = await Promise.resolve()
      .then(() => engine.add_endpoint(request.kind, { ...request.request, name }))
      .catch(the_error)
    if (created instanceof Error) return created
    const node = {
      name,
      role,
      kind: node_kind(role),
      address,
      engine_id: created?.id ?? null,
      ringFd: record?.ringFd ?? null,
      ringBytes: record?.ringBytes ?? null,
      properties: { ...(record?.properties ?? {}) },
    }
    nodes.set(name, node)
    await sync_service()
    const routed = await route_node(role, name, prior_default)
    if (routed instanceof Error) log(`bt audio default route failed: ${routed.message}`)
    return node
  }

  const remove_node = async (name) => {
    const node = nodes.get(name)
    if (node === undefined) return null
    nodes.delete(name)
    const engine = service?.engine ?? null
    if (engine !== null && typeof engine.remove_endpoint === 'function' && node.engine_id !== null) {
      const result = await Promise.resolve().then(() => engine.remove_endpoint(node.engine_id)).catch(the_error)
      if (result instanceof Error) return result
    }
    await sync_service()
    return node
  }

  const register_endpoints = async (target_bus = attached_bus) => {
    if (stopped) return new Error('audio: Bluetooth A2DP manager is stopped')
    if (target_bus === null || target_bus === undefined) return new Error('audio: no Bluetooth D-Bus connection')
    attached_bus = target_bus
    const failures = []
    for (const role of BT_ROLES) {
      const reply = await register_one(attached_bus, adapter_path, role, endpoint_base, capabilities)
      if (reply instanceof Error) {
        failures.push(reply)
        continue
      }
      endpoints.set(reply.path, reply)
    }
    return failures.length === 0 ? null : failures[0]
  }

  const unregister_endpoints = async () => {
    const failures = []
    for (const [path, endpoint] of [...endpoints]) {
      const reply = await media_call(attached_bus, adapter_path, 'UnregisterEndpoint', 'o', [path])
      if (reply instanceof Error && !is_endpoint_not_present(reply)) {
        failures.push(reply)
        continue
      }
      endpoints.delete(path)
      if (endpoint !== null) endpoint.released = true
    }
    return failures.length === 0 ? null : failures[0]
  }

  const select_configuration = (role, remote_capabilities) => {
    const selected = select_sbc_capabilities(remote_capabilities, capabilities)
    return { signature: 'ay', body: [selected] }
  }

  const set_configuration = async (role, transport_path, properties = null) => {
    const address = address_from_transport_path(transport_path) || property_text(properties, 'Address')
    const node = await add_node(role, address)
    if (node instanceof Error) return node
    const entry = {
      path: String(transport_path ?? ''),
      role,
      address,
      node: node.name,
      state: 'pending',
      fd: null,
      volume: 0,
    }
    transports.set(entry.path, entry)
    return entry
  }

  const clear_configuration = async (transport_path) => {
    const entry = transports.get(String(transport_path ?? ''))
    if (entry === undefined) return null
    transports.delete(entry.path)
    if (entry.fd !== null && typeof close_fd === 'function') {
      await Promise.resolve().then(() => close_fd(entry.fd)).catch(the_error)
    }
    await remove_node(entry.node)
    return entry
  }

  const acquire_transport = async (transport_path, options = {}) => {
    const member = options.try_acquire === true ? 'TryAcquire' : 'Acquire'
    const reply = await call_bus_fds(attached_bus, {
      destination: BLUEZ,
      path: String(transport_path ?? ''),
      interface: TRANSPORT_IFACE,
      member,
      signature: '',
      body: [],
    })
    const parsed = parse_transport_reply(reply)
    if (parsed instanceof Error) return parsed
    const path = String(transport_path ?? '')
    const entry = transports.get(path) ?? {
      path,
      role: null,
      address: address_from_transport_path(path),
      node: null,
      state: 'idle',
      fd: null,
      volume: 0,
    }
    entry.fd = parsed.fd
    entry.volume = parsed.volume
    entry.state = 'active'
    transports.set(path, entry)
    const node = entry.node !== null ? nodes.get(entry.node) : null
    if (node !== undefined && node !== null) {
      node.volume = parsed.volume
      const applied = await apply_node_volume(node, volume_to_milli(parsed.volume))
      if (applied instanceof Error) log(`bt audio volume failed: ${applied.message}`)
    }
    return { ...parsed, path }
  }

  const release_transport = async (transport_path) => {
    const path = String(transport_path ?? '')
    const reply = await call_bus(attached_bus, {
      destination: BLUEZ,
      path,
      interface: TRANSPORT_IFACE,
      member: 'Release',
      signature: '',
      body: [],
    })
    const entry = transports.get(path) ?? null
    if (entry !== null) {
      if (entry.fd !== null && typeof close_fd === 'function') {
        await Promise.resolve().then(() => close_fd(entry.fd)).catch(the_error)
      }
      entry.fd = null
      entry.state = 'idle'
    }
    return reply instanceof Error ? reply : null
  }

  const register_endpoint = async (record) => {
    if (record === null || typeof record !== 'object') return new Error('audio: invalid Bluetooth endpoint record')
    const role = record.direction === 'capture' ? 'sink' : 'source'
    const address = String(record.properties?.['bluetooth.device'] ?? '')
    const node = await add_node(role, address, record)
    if (node instanceof Error) return node
    return { id: node.engine_id, name: node.name, ringFd: node.ringFd, ringBytes: node.ringBytes }
  }

  const unregister_endpoint = async (record) => {
    if (record === null || typeof record !== 'object') return null
    await remove_node(endpoint_record_name(record))
    return null
  }

  const set_endpoint_volume = async (record, milli = 0, volume = null) => {
    if (record === null || typeof record !== 'object') return new Error('audio: invalid Bluetooth endpoint record')
    const node = nodes.get(endpoint_record_name(record)) ?? null
    if (node === null) return new Error('audio: Bluetooth endpoint node not found')
    const clamped = Math.max(0, Math.min(1000, Number(milli) || 0))
    if (Number.isInteger(volume)) node.volume = volume
    node.milli = clamped
    return apply_node_volume(node, clamped)
  }

  const sound_bridge = {
    register_endpoint,
    unregister_endpoint,
    set_endpoint_volume,
    set_volume: set_endpoint_volume,
  }

  const endpoint_handlers = (role) => ({
    select_configuration: (remote) => select_sbc_capabilities(remote, capabilities),
    select_properties: (properties) => select_sbc_properties(role, properties, capabilities),
    set_configuration: (transport_path, properties) => set_configuration(role, transport_path, properties),
    clear_configuration: (transport_path) => clear_configuration(transport_path),
    release: () => null,
  })

  const start = async () => {
    if (service?.config?.bt_a2dp === false) return null
    if (attached_bus === null || attached_bus === undefined) return null
    return register_endpoints(attached_bus)
  }

  const stop = async () => {
    if (stopped) return null
    stopped = true
    for (const path of [...transports.keys()]) await clear_configuration(path)
    for (const name of [...nodes.keys()]) await remove_node(name)
    return unregister_endpoints()
  }

  const snapshot = () => ({
    policy: chosen_policy,
    endpoints: [...endpoints.values()].map((entry) => ({ path: entry.path, role: entry.role })),
    transports: [...transports.values()].map((entry) => ({ ...entry })),
    nodes: [...nodes.values()].map((entry) => ({ ...entry, properties: { ...entry.properties } })),
  })

  return {
    bus: () => attached_bus,
    attach_bus: async (next) => {
      attached_bus = next
      if (next === null || next === undefined || stopped) return null
      if (service?.config?.bt_a2dp === false || endpoints.size > 0) return null
      return register_endpoints(next)
    },
    policy: () => chosen_policy,
    endpoints: () => new Map(endpoints),
    transports: () => new Map(transports),
    nodes: () => new Map(nodes),
    start,
    stop,
    register_endpoints,
    unregister_endpoints,
    select_configuration,
    set_configuration,
    clear_configuration,
    acquire_transport,
    release_transport,
    register_endpoint,
    unregister_endpoint,
    endpoint_handlers,
    sound_bridge,
    snapshot,
  }
}

export const connect_bluez_bus = async (options = {}) => {
  if (options.bus !== undefined && options.bus !== null) return options.bus
  const address = options.address ?? options.env?.DBUS_SYSTEM_BUS_ADDRESS ?? 'unix:path=/run/dbus/system_bus_socket'
  const { connect: connect_fn, load: load_fn, ...rest } = options
  const request = { ...rest, address, unix_fd: true }
  if (typeof connect_fn === 'function') return Promise.resolve().then(() => connect_fn(request)).catch(the_error)
  const loader = typeof load_fn === 'function' ? load_fn : () => import('../dbus/index.js')
  const dbus = await Promise.resolve().then(loader).catch(the_error)
  if (dbus instanceof Error) return dbus
  return Promise.resolve().then(() => dbus.connect(request)).catch(the_error)
}
