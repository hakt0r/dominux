import { DXBT } from '../../../backend/bt.js'
import { SDP_PSM } from '../sdp/constants.js'
import { create_sdp_client } from '../sdp/client.js'
import { create_l2cap_exchange } from '../sdp/transport.js'
import { parse_hfp_record } from '../sdp/records.js'
import { normalize_uuid } from '../sdp/uuid.js'
import { create_native_l2cap_channel } from '../l2cap.js'
import { create_hfp_session } from './session.js'
import { create_hfp_audio } from './sco.js'
import {
  HFP_ATTRIBUTES, HFP_CODEC, HFP_SEARCH_UUIDS,
} from './constants.js'

const ADDRESS_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i
const HFP_UUIDS = Object.freeze(new Set([
  normalize_uuid('111e'), normalize_uuid('111f'), normalize_uuid('1108'),
  normalize_uuid('1112'), normalize_uuid('1131'),
]))
const the_error = (error) => error
const noop = () => {}
const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms)
})

const normalize_address = (value) => {
  if (typeof value !== 'string') return null
  const text = value.trim().toUpperCase()
  return ADDRESS_PATTERN.test(text) ? text : null
}

const as_input = (input) => (typeof input === 'string' ? { address: input } : (input ?? {}))

export const is_hfp_device = (record) => {
  if (record === null || typeof record !== 'object') return false
  const uuids = Array.isArray(record.uuids) ? record.uuids : []
  return uuids.some((uuid) => HFP_UUIDS.has(normalize_uuid(uuid)))
}

const ok_or_error = (result, what) => {
  if (result instanceof Error) return result
  const value = typeof result === 'bigint' ? Number(result) : result
  if (typeof value === 'number' && value < 0) {
    const error = new Error(`hfp: ${what} failed (${value})`)
    error.code = value
    return error
  }
  return null
}

export const create_hfp_host = ({
  native = null,
  sound = null,
  now = Date.now,
  timeout_ms = 5000,
  security_level = DXBT.SECURITY_MEDIUM,
  wait = null,
} = {}) => {
  const connections = new Map()

  const invoke = async (name, ...args) => {
    if (native === null || native === undefined || typeof native[name] !== 'function') {
      return new Error(`bt: native ${name} is unavailable`)
    }
    return Promise.resolve().then(() => native[name](...args)).catch(the_error)
  }

  const default_wait = async () => {
    if (native !== null && typeof native.dispatch === 'function') {
      await Promise.resolve().then(() => native.dispatch(10)).catch(the_error)
      return
    }
    await sleep(1)
  }

  const close_fd = async (fd) => {
    if (typeof fd !== 'number' || fd < 0) return null
    const result = await invoke('close', fd)
    return ok_or_error(result, 'close')
  }

  const find_hfp_record = async (address, address_type) => {
    const opened = await invoke('sock_open', DXBT.PROTO.L2CAP)
    if (opened instanceof Error) return opened
    const fd = Number(opened)
    if (!Number.isInteger(fd) || fd < 0) return new Error('hfp: invalid L2CAP fd')
    const connected = ok_or_error(await invoke('l2cap_connect', fd, address, address_type, SDP_PSM, 0), 'l2cap connect')
    if (connected instanceof Error) {
      await close_fd(fd)
      return connected
    }
    const exchange = create_l2cap_exchange({
      native, fd, now, timeout_ms, wait: typeof wait === 'function' ? wait : default_wait,
    })
    const client = create_sdp_client({ exchange, max_bytes: 1024 })
    let last_error = new Error('sdp: no HFP/HSP service record found')
    for (const uuid of HFP_SEARCH_UUIDS) {
      const records = await client.search_attributes({
        uuids: [uuid], attribute_ids: HFP_ATTRIBUTES, max_bytes: 1024,
      })
      if (records instanceof Error) {
        last_error = records
        continue
      }
      for (const attributes of records.slice(0, 8)) {
        const parsed = parse_hfp_record(attributes)
        if (!(parsed instanceof Error)) {
          await close_fd(fd)
          return parsed
        }
        last_error = parsed
      }
    }
    await close_fd(fd)
    return last_error
  }

  const open_rfcomm = async (address, channel) => {
    const opened = await invoke('sock_open', DXBT.PROTO.RFCOMM)
    if (opened instanceof Error) return opened
    const fd = Number(opened)
    if (!Number.isInteger(fd) || fd < 0) return new Error('hfp: invalid RFCOMM fd')
    if (security_level !== null) {
      const secured = ok_or_error(await invoke('set_security', fd, security_level), 'set security')
      if (secured instanceof Error) {
        await close_fd(fd)
        return secured
      }
    }
    const connected = ok_or_error(await invoke('rfcomm_connect', fd, address, channel), 'rfcomm connect')
    if (connected instanceof Error) {
      await close_fd(fd)
      return connected
    }
    return fd
  }

  const connect = async (input = {}) => {
    const request = as_input(input)
    const address = normalize_address(request.address)
    if (address === null) return new Error('hfp: invalid device address')
    if (connections.has(address)) return connections.get(address)
    if (native === null || native === undefined) return new Error('hfp: native Bluetooth library missing')
    const address_type = request.address_type ?? request.record?.address_type ?? 0
    const record = request.hfp_record ?? await find_hfp_record(address, address_type)
    if (record instanceof Error) return record
    const rfcomm_channel = Number(request.channel ?? record.rfcomm_channel)
    if (!Number.isInteger(rfcomm_channel) || rfcomm_channel < 1 || rfcomm_channel > 30) {
      return new Error(`hfp: invalid RFCOMM channel ${record.rfcomm_channel}`)
    }
    const fd = await open_rfcomm(address, rfcomm_channel)
    if (fd instanceof Error) return fd
    const transport = create_native_l2cap_channel({
      native, fd, now, timeout_ms, wait: typeof wait === 'function' ? wait : default_wait,
    })
    const role = record.role === 'audio_gateway' ? 'handsfree' : 'audio_gateway'
    const session = create_hfp_session({ role, channel: transport, now, on_event: request.on_event ?? null })
    const connection = {
      address,
      address_type,
      rfcomm_channel,
      role,
      record,
      transport,
      session,
      audio: null,
      connected_at: now(),
    }
    connections.set(address, connection)
    if (request.handshake !== false) await session.start()
    return connection
  }

  const connect_audio = async (address, options = {}) => {
    const normalized = normalize_address(address)
    const connection = connections.get(normalized)
    if (connection === undefined) return new Error(`hfp: unknown connection ${address}`)
    if (connection.audio !== null) return connection.audio
    const codec = options.codec ?? HFP_CODEC.CVSD
    const audio = await create_hfp_audio({
      native,
      sound,
      address: normalized,
      codec,
      ringBytes: options.ringBytes,
      ringFd: options.ringFd,
      security_level,
    })
    if (audio instanceof Error) return audio
    connection.audio = audio
    return audio
  }

  const disconnect = async (input = {}) => {
    const address = normalize_address(as_input(input).address)
    if (address === null) return new Error('hfp: invalid device address')
    const connection = connections.get(address)
    if (connection === undefined) return null
    connections.delete(address)
    if (connection.audio !== null) {
      const closed = await Promise.resolve().then(() => connection.audio.close()).catch(the_error)
      if (closed instanceof Error) return closed
    }
    return connection.session.close()
  }

  const disconnect_all = async () => {
    const addresses = [...connections.keys()]
    const results = await Promise.all(addresses.map((address) => disconnect(address)))
    return results.find((result) => result instanceof Error) ?? null
  }

  const tick = async () => {
    for (const connection of [...connections.values()]) {
      if (typeof connection.transport.pump !== 'function') continue
      await Promise.resolve().then(() => connection.transport.pump()).catch(noop)
    }
    return null
  }

  return {
    connect,
    connect_audio,
    disconnect,
    disconnect_all,
    tick,
    poll: tick,
    cleanup: disconnect_all,
    connected: () => [...connections.keys()],
    connections: () => new Map(connections),
    find_hfp_record: (address, address_type = 0) =>
      find_hfp_record(normalize_address(address), address_type),
  }
}
