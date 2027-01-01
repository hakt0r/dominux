import { DXBT } from '../../../backend/bt.js'
import { ATT_MTU_MAX } from '../att/constants.js'
import { create_att_transport } from '../att/transport.js'
import { create_gatt_client } from '../gatt/client.js'
import { same_uuid } from '../gatt/uuid.js'
import { is_hid_device } from '../hid/index.js'
import { setup_hogp } from './device.js'
import { create_uhid_bridge } from './uhid.js'
import { attempt, noop } from '../../../async.js'
import { as_address_input as as_input, normalize_address } from '../../address.js'
import { native_invoke, native_wait, ok_or_error } from '../native.js'
export const HOGP_SECURITY_LEVEL = DXBT.SECURITY_MEDIUM
export const HOGP_UUID = 0x1812
export const CLASSIC_HID_UUID = 0x1124
export const is_hogp_device = (record) => {
  if (record === null || typeof record !== 'object') return false
  const uuids = Array.isArray(record.uuids) ? record.uuids : []
  const has_hogp = uuids.some((uuid) => same_uuid(uuid, HOGP_UUID))
  const has_classic = uuids.some((uuid) => same_uuid(uuid, CLASSIC_HID_UUID))
  const ble_address = Number(record.address_type ?? 0) !== 0
  if (ble_address) return has_hogp || is_hid_device(record)
  return has_hogp && !has_classic
}
export const create_hogp_host = (
  {
    native = null,
    now = Date.now,
    timeout_ms = 5000,
    security_level = HOGP_SECURITY_LEVEL,
    wait = null,
    uhid_bus = 5,
    on_battery = noop,
    on_error = noop,
  } = {},
) => {
  const connections = new Map()
  const wait_fn = typeof wait === 'function' ? wait : null
  const invoke = native_invoke(native, 'hogp')
  const default_wait = (events, timeout_ms) => native_wait(native, timeout_ms)
  const wait_once = async (events, timeout_ms) => {
    if (wait_fn !== null) {
      await wait_fn(events, timeout_ms)
      return
    }
    await default_wait(events, timeout_ms)
  }
  const close_fd = async (fd) => {
    if (typeof fd !== 'number' || fd < 0) return null
    const result = await invoke('close', fd)
    return result instanceof Error ? result : null
  }
  const open_att = async (address, address_type) => {
    const opened = await invoke('sock_open', DXBT.PROTO.L2CAP)
    if (opened instanceof Error) return opened
    const fd = Number(opened)
    if (!Number.isInteger(fd) || fd < 0) return new Error('hogp: invalid L2CAP fd')
    if (security_level !== null) {
      const secured = ok_or_error(await invoke('set_security', fd, security_level), 'set security', 'hogp')
      if (secured instanceof Error) {
        await close_fd(fd)
        return secured
      }
    }
    const connected = ok_or_error(
      await invoke('l2cap_connect', fd, address, address_type, 0, DXBT.L2CAP_CID_ATT),
      'l2cap connect',
      'hogp',
    )
    if (connected instanceof Error) {
      await close_fd(fd)
      return connected
    }
    return fd
  }
  const connect = async (input) => {
    const request = as_input(input)
    const address = normalize_address(request.address)
    if (address === null) return new Error('hogp: invalid device address')
    if (connections.has(address)) return connections.get(address)
    if (native === null || native === undefined) return new Error('hogp: native Bluetooth library missing')
    const address_type = request.address_type ?? request.record?.address_type ?? 0
    const fd = await open_att(address, address_type)
    if (fd instanceof Error) return fd
    const transport = create_att_transport({ native, fd, now, timeout_ms, wait: wait_once })
    const gatt = create_gatt_client({
      request: transport.request,
      send: transport.send,
      on_mtu: (value) => transport.set_mtu(value),
      on_error,
    })
    transport.set_handler((pdu) => gatt.handle_pdu(pdu))
    const uhid = create_uhid_bridge({ native, bus: uhid_bus })
    const fail = async (error) => {
      await attempt(() => uhid.destroy())
      await close_fd(fd)
      return error
    }
    const mtu = await gatt.exchange_mtu(ATT_MTU_MAX)
    if (mtu instanceof Error) return fail(mtu)
    const discovered = await gatt.discover_all()
    if (discovered instanceof Error) return fail(discovered)
    const session = await setup_hogp({
      gatt,
      uhid,
      record: request.record ?? {},
      options: request.options ?? {},
      on_battery: (level) => on_battery(address, level),
      on_error,
    })
    if (session instanceof Error) return fail(session)
    const connection = { ...session, address, address_type, connected_at: now(), fd, gatt, transport, uhid }
    connections.set(address, connection)
    return connection
  }
  const disconnect = async (input) => {
    const request = as_input(input)
    const address = normalize_address(request.address)
    if (address === null) return new Error('hogp: invalid device address')
    const connection = connections.get(address)
    if (connection === undefined) return null
    connections.delete(address)
    const destroyed = await attempt(() => connection.uhid.destroy())
    const closed = await close_fd(connection.fd)
    if (destroyed instanceof Error) return destroyed
    return closed instanceof Error ? closed : null
  }
  const disconnect_all = async () => {
    const addresses = [...connections.keys()]
    const results = await Promise.all(addresses.map((address) => disconnect(address)))
    return results.find((result) => result instanceof Error) ?? null
  }
  const poll = async () => {
    let count = 0
    for (const connection of connections.values()) {
      const result = await attempt(() => connection.transport.poll())
      if (result instanceof Error) {
        if (typeof on_error === 'function') on_error(result)
        continue
      }
      count += result
    }
    return count
  }
  const reconnect = async (input) => {
    const request = as_input(input)
    await disconnect(request)
    return connect(request)
  }
  const write_output = async (input, report_id, data) => {
    const request = as_input(input)
    const address = normalize_address(request.address)
    const connection = address === null ? undefined : connections.get(address)
    if (connection === undefined) return new Error('hogp: device is not connected')
    return connection.write_output(report_id, data)
  }
  return {
    connect,
    disconnect,
    disconnect_all,
    cleanup: disconnect_all,
    reconnect,
    poll,
    write_output,
    connected: () => [...connections.keys()],
    connections: () => new Map(connections),
  }
}
