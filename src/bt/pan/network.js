import { DXBT } from '../../backend/bt.js'
import { NETWORK_IFACE, NETWORK_SERVER_IFACE, bluez_error } from '../dbus/names.js'
import { network_interface, network_server_interface } from '../dbus/network.js'
import { normalize_address } from '../dbus/objects.js'
import { normalize_uuid } from '../profiles/sdp/uuid.js'
import { open_native_l2cap, create_native_l2cap_channel } from '../profiles/l2cap.js'
import {
  BNEP_CONTROL, BNEP_PSM, BNEP_RESPONSE, BNEP_UUID, PAN_UUIDS,
} from './constants.js'
import {
  decode_bnep, encode_setup_conn_req,
} from './bnep.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error
const noop = () => {}
const RESPONSE_TEXT = Object.freeze({
  [BNEP_RESPONSE.INVALID_DST]: 'invalid destination UUID',
  [BNEP_RESPONSE.INVALID_SRC]: 'invalid source UUID',
  [BNEP_RESPONSE.INVALID_SVC]: 'invalid service',
  [BNEP_RESPONSE.NOT_ALLOWED]: 'connection not allowed',
})

const concat = (left, right) => {
  if (left.length === 0) return right
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

const normalized_pan_uuid = (value) => {
  const normalized = normalize_uuid(value)
  return normalized !== null && PAN_UUIDS.includes(normalized)
    ? normalized
    : bluez_error('InvalidArguments', `unknown PAN UUID ${value}`)
}

export const is_pan_device = (record) => {
  if (record === null || typeof record !== 'object') return false
  const uuids = Array.isArray(record.uuids) ? record.uuids : []
  return uuids.some((uuid) => PAN_UUIDS.includes(normalize_uuid(uuid)))
}

const setup_response = (bytes) => {
  const packet = decode_bnep(bytes)
  if (packet instanceof Error) return packet
  if (packet.type !== 'control' || packet.control !== BNEP_CONTROL.SETUP_CONN_RSP) {
    return new Error('bnep: expected setup connection response')
  }
  return packet
}

const exchange_control = (channel, request, timeout_ms) => {
  if (typeof channel?.request === 'function') return Promise.resolve().then(() => channel.request(request)).catch(the_error)
  return new Promise((resolve) => {
    let buffer = EMPTY
    let settled = false
    let off = noop
    const finish = (value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      off()
      resolve(value)
    }
    const timer = setTimeout(() => finish(new Error('bnep: setup response timed out')), Math.max(1, timeout_ms))
    off = typeof channel.on_data === 'function'
      ? channel.on_data((chunk) => {
          if (!(chunk instanceof Uint8Array)) return
          buffer = concat(buffer, chunk)
          const parsed = setup_response(buffer)
          if (!(parsed instanceof Error)) finish(parsed)
          else if (buffer.length >= 4) finish(parsed)
        })
      : noop
    Promise.resolve().then(() => channel.send(request)).catch(the_error).then((sent) => {
      if (sent instanceof Error) finish(sent)
    })
    if (typeof channel.pump === 'function') Promise.resolve().then(() => channel.pump()).catch(noop)
  })
}

const default_channel = async ({ native, address, address_type, uuid, timeout_ms, now }) => {
  if (native === null || native === undefined) return new Error('pan: native Bluetooth library missing')
  const fd = await open_native_l2cap({
    native, address, address_type, psm: BNEP_PSM, security_level: DXBT.SECURITY_MEDIUM,
  })
  if (fd instanceof Error) return fd
  return create_native_l2cap_channel({ native, fd, now, timeout_ms })
}

export const create_pan_manager = ({
  path,
  server = null,
  native = null,
  ops = {},
  now = Date.now,
  enabled = false,
  local_uuid = BNEP_UUID.PANU,
  timeout_ms = 5000,
} = {}) => {
  const connections = new Map()
  const bridges = new Map()
  const device_paths = new Map()
  let next_interface = 0
  let started = false

  const notify_device = (address) => {
    if (server === null) return null
    const device_path = device_paths.get(address)
    if (device_path === undefined) return null
    server.notify(device_path, NETWORK_IFACE, ['Connected', 'Interface', 'UUID'])
    return null
  }

  const open_channel = async (address, address_type, uuid) => {
    if (typeof ops.open_transport === 'function') {
      return Promise.resolve().then(() => ops.open_transport({
        address, address_type, psm: BNEP_PSM, uuid,
      })).catch(the_error)
    }
    if (native !== null) return default_channel({ native, address, address_type, uuid, timeout_ms, now })
    return new Error('pan: no transport is available')
  }

  const connect_netdev = async (details) => {
    if (typeof ops.create_netdev !== 'function') return { name: details.name, path: `/net/${details.name}` }
    const result = await Promise.resolve().then(() => ops.create_netdev(details)).catch(the_error)
    if (result instanceof Error) return result
    return {
      name: result?.name ?? details.name,
      path: result?.path ?? `/net/${result?.name ?? details.name}`,
    }
  }

  const setup = async (channel, requested, local) => {
    const request = encode_setup_conn_req({ destination_uuid: requested, source_uuid: local })
    if (request instanceof Error) return request
    const reply = await exchange_control(channel, request, timeout_ms)
    if (reply instanceof Error) return reply
    if (reply.code !== BNEP_RESPONSE.SUCCESS) {
      return bluez_error('Failed', RESPONSE_TEXT[reply.code] ?? `BNEP setup failed (${reply.code})`)
    }
    return null
  }

  const interface_name = async (details) => {
    if (typeof ops.interface_name === 'function') {
      const name = await Promise.resolve().then(() => ops.interface_name(details)).catch(the_error)
      if (name instanceof Error) return name
      return String(name)
    }
    const name = `bnep${next_interface}`
    next_interface += 1
    return name
  }

  const close_channel = async (channel) => {
    if (channel !== null && typeof channel.close === 'function') {
      await Promise.resolve().then(() => channel.close()).catch(noop)
    }
    return null
  }

  const connect = async (address, value, options = {}) => {
    if (!enabled) return bluez_error('NotSupported', 'PAN is disabled')
    const normalized = normalize_address(address)
    if (normalized === null) return bluez_error('InvalidArguments', `invalid device address ${address}`)
    const requested = normalized_pan_uuid(value)
    if (requested instanceof Error) return requested
    if (connections.has(normalized)) return bluez_error('AlreadyExists', `${normalized} is already connected`)
    const local = options.local_uuid ?? local_uuid
    const address_type = options.address_type ?? 0
    const channel = await open_channel(normalized, address_type, requested)
    if (channel instanceof Error) return channel
    const failed = await setup(channel, requested, local)
    if (failed instanceof Error) {
      await close_channel(channel)
      return failed
    }
    const name = await interface_name({ address: normalized, uuid: requested, local_uuid: local })
    if (name instanceof Error) {
      await close_channel(channel)
      return name
    }
    const created = await connect_netdev({
      name, address: normalized, uuid: requested, local_uuid: local,
      local_address: options.local_address ?? ops.local_address ?? null,
    })
    if (created instanceof Error) {
      await close_channel(channel)
      return created
    }
    const connection = {
      address: normalized,
      address_type,
      uuid: requested,
      local_uuid: local,
      interface: created.name,
      path: created.path,
      channel,
      connected_at: now(),
    }
    connections.set(normalized, connection)
    notify_device(normalized)
    return connection
  }

  const disconnect = async (address) => {
    const normalized = normalize_address(address)
    if (normalized === null) return bluez_error('InvalidArguments', `invalid device address ${address}`)
    const connection = connections.get(normalized)
    if (connection === undefined) return bluez_error('NotConnected', `${normalized} is not connected`)
    await close_channel(connection.channel)
    if (typeof ops.remove_netdev === 'function') {
      const removed = await Promise.resolve().then(() => ops.remove_netdev({
        name: connection.interface, address: normalized, uuid: connection.uuid,
      })).catch(the_error)
      if (removed instanceof Error) return removed
    }
    connections.delete(normalized)
    notify_device(normalized)
    return null
  }

  const interface_for = (address, device_path_value = null) => {
    const normalized = normalize_address(address)
    if (normalized === null) return bluez_error('InvalidArguments', `invalid device address ${address}`)
    if (device_path_value !== null) device_paths.set(normalized, device_path_value)
    const record = () => connections.get(normalized) ?? null
    return network_interface({
      connected: () => record() !== null,
      interface_name: () => record()?.interface ?? '',
      uuid: () => record()?.uuid ?? '',
      connect: async (uuid) => {
        const connection = await connect(normalized, uuid)
        if (connection instanceof Error) return connection
        return { signature: 'o', body: [connection.path] }
      },
      disconnect: () => disconnect(normalized),
    })
  }

  const register = (uuid, bridge) => {
    if (!enabled) return bluez_error('NotSupported', 'PAN is disabled')
    const normalized = normalized_pan_uuid(uuid)
    if (normalized instanceof Error) return normalized
    if (typeof bridge !== 'string' || bridge === '') return bluez_error('InvalidArguments', 'bridge is required')
    if (bridges.has(normalized)) return bluez_error('AlreadyExists', `server ${normalized} is already registered`)
    bridges.set(normalized, { uuid: normalized, bridge, registered_at: now() })
    return null
  }

  const unregister = (uuid) => {
    const normalized = normalized_pan_uuid(uuid)
    if (normalized instanceof Error) return normalized
    if (!bridges.has(normalized)) return bluez_error('DoesNotExist', `server ${normalized} is not registered`)
    bridges.delete(normalized)
    return null
  }

  const tick = async () => {
    for (const connection of connections.values()) {
      if (typeof connection.channel.pump !== 'function') continue
      await Promise.resolve().then(() => connection.channel.pump()).catch(noop)
    }
    return null
  }

  const start = () => {
    if (started) return true
    if (!enabled || !server) return false
    started = true
    server.add_interface(path, NETWORK_SERVER_IFACE, network_server_interface({ register, unregister }))
    return true
  }

  const stop = async () => {
    for (const address of [...connections.keys()]) await disconnect(address)
    bridges.clear()
    if (started && server) server.remove_interface(path, NETWORK_SERVER_IFACE)
    started = false
    return null
  }

  start()

  return {
    path,
    enabled,
    connect,
    disconnect,
    interface_for,
    register,
    unregister,
    tick,
    start,
    stop,
    connections: () => new Map(connections),
    bridges: () => new Map(bridges),
  }
}
