import { create_server } from '../dbus/server.js'
import {
  OBEX_AGENT_MANAGER_IFACE, OBEX_CLIENT_IFACE, OBEX_SERVICE, OBEX_SESSION_IFACE, OBEX_TRANSFER_IFACE,
  ERROR, bluez_error,
} from '../dbus/names.js'
import {
  obex_agent_manager_interface, obex_client_interface, obex_session_interface, obex_transfer_interface,
} from '../dbus/obex.js'
import { as_bytes, as_text, as_uint, option_get } from '../dbus/variants.js'
import { normalize_address } from '../dbus/objects.js'
import { normalize_uuid } from '../profiles/sdp/uuid.js'
import { create_obex_client } from './client.js'
import { create_channel_exchange } from './exchange.js'
import { OBEX_SETPATH, OBEX_UUIDS } from './constants.js'
import { validate_object_path } from '../../dbus/validate.js'

const the_error = (error) => error
const noop = () => {}
const EMPTY = new Uint8Array(0)
const OBEX_ROOT = '/org/bluez/obex'
const MAX_SESSIONS = 16

const hex_bytes = (hex) => {
  const out = new Uint8Array(hex.length / 2)
  for (let index = 0; index < out.length; index += 1) {
    out[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  return out
}

const target_bytes = (value) => {
  const bytes = as_bytes(value)
  if (bytes !== null) return bytes.slice()
  const normalized = normalize_uuid(value ?? OBEX_UUIDS.OBEX)
  if (normalized === null) return bluez_error('InvalidArguments', 'invalid session target UUID')
  return hex_bytes(normalized.replace(/-/g, ''))
}


const session_record = ({ path, session_id, destination, source, target, root, now, owner }) => ({
  path, id: session_id, destination, source, target, root, owner,
  connected: false,
  channel: null,
  client: null,
  transfers: new Map(),
  next_transfer: 0,
  created_at: now(),
})

const transfer_record = ({ path, session, name, filename, size, now }) => ({
  path, session, name, filename, size, transferred: 0,
  status: 'queued', created_at: now(), modified_at: now(),
})

export const create_obex_service = ({
  bus,
  server: shared_server = null,
  open_transport = null,
  read_file = null,
  write_file = null,
  now = Date.now,
  timeout_ms = 5000,
  request_name = true,
  root = OBEX_ROOT,
  session_root = `${OBEX_ROOT}/client`,
} = {}) => {
  const own_server = shared_server === null
  const server = shared_server ?? create_server({ bus, now })
  const sessions = new Map()
  const agents = new Map()
  let next_session = 0
  let started = false
  let name_owned = false

  const session_of = (session_path) => {
    const session = sessions.get(session_path)
    return session === undefined ? bluez_error('DoesNotExist', `unknown session ${session_path}`) : session
  }

  const close_channel = async (session) => {
    if (session.channel !== null && typeof session.channel.close === 'function') {
      await Promise.resolve().then(() => session.channel.close()).catch(noop)
    }
    session.channel = null
    session.client = null
    session.connected = false
    return null
  }

  const require_client = (session) =>
    session.connected && session.client !== null ? session.client : null

  const add_transfer = (session, { name, filename, size }) => {
    const transfer_path = `${session.path}/transfer${session.next_transfer}`
    session.next_transfer += 1
    const transfer = transfer_record({ path: transfer_path, session: session.path, name, filename, size, now })
    server.add_interface(transfer_path, OBEX_TRANSFER_IFACE, obex_transfer_interface(transfer))
    session.transfers.set(transfer_path, transfer)
    return transfer
  }

  const remove_transfer = (session, transfer) => {
    session.transfers.delete(transfer.path)
    server.remove_interface(transfer.path, OBEX_TRANSFER_IFACE)
    return null
  }

  const open_session_transport = async (session) => {
    if (typeof open_transport !== 'function') return new Error('obex: transport is not available')
    const channel = await Promise.resolve().then(() => open_transport({
      destination: session.destination,
      source: session.source,
      target: session.target,
      channel: session.channel_option,
      psm: session.psm,
    })).catch(the_error)
    if (channel instanceof Error) return channel
    if (channel === null || channel === undefined) return new Error('obex: no transport available')
    return channel
  }

  const connect_session = async (session, target = undefined) => {
    if (session.connected) return null
    const channel = await open_session_transport(session)
    if (channel instanceof Error) return channel
    const exchange = create_channel_exchange({ channel, now, timeout_ms })
    const client = create_obex_client({ exchange })
    const replied = await client.connect({ target: target ?? session.target })
    if (replied instanceof Error) {
      if (typeof channel.close === 'function') await Promise.resolve().then(() => channel.close()).catch(noop)
      return replied
    }
    session.channel = channel
    session.client = client
    session.connected = true
    return null
  }

  const disconnect_session = async (session) => {
    if (!session.connected) return null
    const result = session.client === null ? null : await session.client.disconnect()
    await close_channel(session)
    return result instanceof Error ? result : null
  }

  const session_methods = (session) => ({
    connect: () => connect_session(session),
    disconnect: () => disconnect_session(session),
    set_folder: async (name) => {
      if (require_client(session) === null) return bluez_error('NotReady', 'session is not connected')
      const result = await session.client.setpath({ name, flags: OBEX_SETPATH.NOCREATE })
      if (result instanceof Error) return result
      session.root = session.root.endsWith('/') ? `${session.root}${name}` : `${session.root}/${name}`
      server.notify(session.path, OBEX_SESSION_IFACE, 'Root')
      return null
    },
    create_folder: async (name) => {
      if (require_client(session) === null) return bluez_error('NotReady', 'session is not connected')
      const result = await session.client.setpath({ name, flags: 0 })
      return result instanceof Error ? result : null
    },
    delete: async (name) => {
      if (require_client(session) === null) return bluez_error('NotReady', 'session is not connected')
      const result = await session.client.put({ name, body: EMPTY, length: 0 })
      return result instanceof Error ? result : null
    },
    put_file: async (name, sourcepath) => {
      if (require_client(session) === null) return bluez_error('NotReady', 'session is not connected')
      if (typeof read_file !== 'function') return bluez_error('NotSupported', 'PutFile needs a file reader')
      const bytes = await Promise.resolve().then(() => read_file(sourcepath)).catch(the_error)
      if (bytes instanceof Error) return bluez_error('Failed', bytes.message)
      const data = typeof bytes === 'string'
        ? new TextEncoder().encode(bytes)
        : (as_bytes(bytes) ?? EMPTY)
      const transfer = add_transfer(session, { name, filename: sourcepath, size: data.length })
      transfer.status = 'active'
      server.notify(transfer.path, OBEX_TRANSFER_IFACE, 'Status')
      const result = await session.client.put({
        name, type: 'application/octet-stream', body: data, length: data.length,
      })
      if (result instanceof Error) {
        transfer.status = 'error'
        server.notify(transfer.path, OBEX_TRANSFER_IFACE, 'Status')
        return result
      }
      transfer.transferred = data.length
      transfer.status = 'complete'
      transfer.modified_at = now()
      server.notify(transfer.path, OBEX_TRANSFER_IFACE, ['Status', 'Transferred'])
      return { signature: 'o', body: [transfer.path] }
    },
    get_file: async (name, targetpath) => {
      if (require_client(session) === null) return bluez_error('NotReady', 'session is not connected')
      if (typeof write_file !== 'function') return bluez_error('NotSupported', 'GetFile needs a file writer')
      const result = await session.client.get({ name })
      if (result instanceof Error) return result
      const written = await Promise.resolve().then(() => write_file(targetpath, result.body)).catch(the_error)
      if (written instanceof Error) return bluez_error('Failed', written.message)
      const transfer = add_transfer(session, { name, filename: targetpath, size: result.body.length })
      transfer.transferred = result.body.length
      transfer.status = 'complete'
      transfer.modified_at = now()
      return { signature: 'o', body: [transfer.path] }
    },
    copy_file: async () => bluez_error('NotSupported', 'CopyFile is not implemented'),
  })

  const create_session = (destination, args, sender = '') => {
    const address = normalize_address(destination)
    if (address === null) return bluez_error('InvalidArguments', `invalid destination ${destination}`)
    if (sessions.size >= MAX_SESSIONS) return bluez_error('Failed', 'too many OBEX sessions')
    const session_id = next_session
    next_session += 1
    const path = `${session_root}/session${session_id}`
    if (validate_object_path(path) instanceof Error) return bluez_error('InvalidArguments', `invalid session path ${path}`)
    const target_option = option_get(args, 'Target')
    const target = target_bytes(target_option)
    if (target instanceof Error) return target
    const session = session_record({
      path, session_id, destination: address,
      source: as_text(option_get(args, 'Source'), ''),
      target,
      root: as_text(option_get(args, 'Root'), '/'),
      now, owner: sender,
    })
    session.channel_option = as_uint(option_get(args, 'Channel'), null)
    session.psm = as_uint(option_get(args, 'PSM'), null)
    const methods = session_methods(session)
    Object.assign(session, methods)
    server.add_interface(path, OBEX_SESSION_IFACE, obex_session_interface(session))
    sessions.set(path, session)
    return { signature: 'o', body: [path] }
  }

  const discard_session = async (session) => {
    await close_channel(session)
    for (const transfer of [...session.transfers.values()]) remove_transfer(session, transfer)
    server.remove_interface(session.path, OBEX_SESSION_IFACE)
    sessions.delete(session.path)
    return null
  }

  const remove_session = async (session_path) => {
    const session = sessions.get(session_path)
    if (session === undefined) return bluez_error('DoesNotExist', `unknown session ${session_path}`)
    if (session.connected) await disconnect_session(session)
    return discard_session(session)
  }

  const register_agent = (agent_path, sender = '') => {
    if (validate_object_path(agent_path) instanceof Error) return bluez_error('InvalidArguments', `invalid agent path ${agent_path}`)
    if (agents.has(agent_path)) return bluez_error('AlreadyExists', `agent ${agent_path} is already registered`)
    agents.set(agent_path, { path: agent_path, owner: sender, registered_at: now() })
    return null
  }

  const unregister_agent = (agent_path) => {
    if (!agents.has(agent_path)) return bluez_error('DoesNotExist', `unknown agent ${agent_path}`)
    agents.delete(agent_path)
    return null
  }

  const disconnect = (sender) => {
    for (const [session_path, session] of [...sessions]) {
      if (session.owner === sender) void remove_session(session_path)
    }
    for (const [agent_path, agent] of [...agents]) {
      if (agent.owner === sender) agents.delete(agent_path)
    }
    return null
  }

  const start = async () => {
    if (started) return true
    server.add_interface(root, OBEX_AGENT_MANAGER_IFACE, obex_agent_manager_interface({
      register_agent, unregister_agent,
    }))
    server.add_interface(root, OBEX_CLIENT_IFACE, obex_client_interface({
      create_session, remove_session,
    }))
    if (own_server) server.start()
    if (request_name && typeof bus?.request_name === 'function') {
      const owned = await Promise.resolve().then(() => bus.request_name(OBEX_SERVICE, 0)).catch(the_error)
      if (owned instanceof Error) return owned
      name_owned = true
    }
    started = true
    return true
  }

  const stop = async () => {
    for (const session of [...sessions.values()]) await discard_session(session)
    agents.clear()
    server.remove_interface(root, OBEX_CLIENT_IFACE)
    server.remove_interface(root, OBEX_AGENT_MANAGER_IFACE)
    if (own_server) server.stop()
    if (name_owned && typeof bus?.release_name === 'function') {
      await Promise.resolve().then(() => bus.release_name(OBEX_SERVICE)).catch(noop)
      name_owned = false
    }
    started = false
    return true
  }

  if (typeof server.on_disconnect === 'function') server.on_disconnect(disconnect)

  return {
    server,
    root,
    start,
    stop,
    create_session,
    remove_session,
    connect_session,
    disconnect_session,
    register_agent,
    unregister_agent,
    sessions: () => new Map(sessions),
    agents: () => new Map(agents),
    ready: () => started,
  }
}
