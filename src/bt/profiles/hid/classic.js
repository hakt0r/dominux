import { DXBT } from '../../../backend/bt.js'
import { SDP_ATTR, SDP_PSM, SDP_UUID } from '../sdp/constants.js'
import { normalize_uuid } from '../sdp/codec.js'
import { create_sdp_client } from '../sdp/client.js'
import { create_l2cap_exchange } from '../sdp/transport.js'
import { parse_hid_record } from '../sdp/records.js'

export const HID_ATTRIBUTES = Object.freeze([
  SDP_ATTR.SERVICE_CLASS_ID_LIST,
  SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST,
  SDP_ATTR.ADDITIONAL_PROTOCOL_DESCRIPTOR_LISTS,
  SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST,
  SDP_ATTR.SERVICE_NAME,
  SDP_ATTR.HID_DEVICE_RELEASE_NUMBER,
  SDP_ATTR.HID_PARSER_VERSION,
  SDP_ATTR.HID_DEVICE_SUBCLASS,
  SDP_ATTR.HID_COUNTRY_CODE,
  SDP_ATTR.HID_VIRTUAL_CABLE,
  SDP_ATTR.HID_RECONNECT_INITIATE,
  SDP_ATTR.HID_DESCRIPTOR_LIST,
  SDP_ATTR.HID_BATTERY_POWER,
  SDP_ATTR.HID_REMOTE_WAKE,
  SDP_ATTR.HID_PROFILE_VERSION,
  SDP_ATTR.HID_SUPERVISION_TIMEOUT,
  SDP_ATTR.HID_NORMALLY_CONNECTABLE,
  SDP_ATTR.HID_BOOT_DEVICE,
])

export const HID_SECURITY_LEVEL = DXBT.SECURITY_MEDIUM

const ADDRESS_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i
const the_error = (error) => error
const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms)
})

const normalize_address = (value) => {
  if (typeof value !== 'string') return null
  const text = value.trim().toUpperCase()
  return ADDRESS_PATTERN.test(text) ? text : null
}

const as_input = (input) => (typeof input === 'string' ? { address: input } : (input ?? {}))

export const is_hid_device = (record) => {
  if (record === null || typeof record !== 'object') return false
  const uuids = Array.isArray(record.uuids) ? record.uuids : []
  if (uuids.some((uuid) => normalize_uuid(uuid) === SDP_UUID.HID)) return true
  if (typeof record.icon === 'string' && record.icon.startsWith('input-')) return true
  const major = (Number(record.class) >> 8) & 0x1f
  return major === 0x05
}

const ok_or_error = (result, what) => {
  if (result instanceof Error) return result
  const value = typeof result === 'bigint' ? Number(result) : result
  if (typeof value === 'number' && value < 0) {
    const error = new Error(`bt: ${what} failed (${value})`)
    error.code = value
    return error
  }
  return null
}

export const create_hid_host = ({
  native = null,
  now = Date.now,
  timeout_ms = 5000,
  security_level = HID_SECURITY_LEVEL,
  wait = null,
  max_records = 8,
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

  const open_l2cap = async (address, address_type, psm, security) => {
    const opened = await invoke('sock_open', DXBT.PROTO.L2CAP)
    if (opened instanceof Error) return opened
    const fd = Number(opened)
    if (!Number.isInteger(fd) || fd < 0) return new Error('bt: invalid L2CAP fd')
    if (security !== null) {
      const secured = ok_or_error(await invoke('set_security', fd, security), 'set security')
      if (secured instanceof Error) {
        await close_fd(fd)
        return secured
      }
    }
    const connected = ok_or_error(await invoke('l2cap_connect', fd, address, address_type, psm, 0), 'l2cap connect')
    if (connected instanceof Error) {
      await close_fd(fd)
      return connected
    }
    return fd
  }

  const find_hid_record = async (address, address_type) => {
    const fd = await open_l2cap(address, address_type, SDP_PSM, null)
    if (fd instanceof Error) return fd
    const exchange = create_l2cap_exchange({
      native,
      fd,
      now,
      timeout_ms,
      wait: typeof wait === 'function' ? wait : default_wait,
    })
    const client = create_sdp_client({ exchange, max_bytes: 1024 })
    const records = await client.search_attributes({
      uuids: [SDP_UUID.HID],
      attribute_ids: HID_ATTRIBUTES,
      max_bytes: 1024,
    })
    await close_fd(fd)
    if (records instanceof Error) return records
    const capped = records.slice(0, max_records)
    let last_error = new Error('sdp: no HID service record found')
    for (const attributes of capped) {
      const parsed = parse_hid_record(attributes)
      if (!(parsed instanceof Error)) return parsed
      last_error = parsed
    }
    return last_error
  }

  const connect = async (input) => {
    const request = as_input(input)
    const address = normalize_address(request.address)
    if (address === null) return new Error('bt: invalid device address')
    if (connections.has(address)) return connections.get(address)
    if (native === null || native === undefined) return new Error('bt: native Bluetooth library missing')
    const address_type = request.address_type ?? request.record?.address_type ?? 0
    const hid = await find_hid_record(address, address_type)
    if (hid instanceof Error) return hid
    const ctrl_fd = await open_l2cap(address, address_type, hid.control_psm, security_level)
    if (ctrl_fd instanceof Error) return ctrl_fd
    const intr_fd = await open_l2cap(address, address_type, hid.interrupt_psm, security_level)
    if (intr_fd instanceof Error) {
      await close_fd(ctrl_fd)
      return intr_fd
    }
    const record = request.record ?? null
    const options = request.options ?? {}
    const name = String(options.name ?? request.name ?? record?.name ?? record?.alias ?? hid.service_name ?? address)
    const vendor = Number(options.vendor ?? request.vendor ?? record?.vendor_id ?? 0)
    const product = Number(options.product ?? request.product ?? record?.product_id ?? 0)
    const version = Number(options.version ?? request.version ?? record?.version ?? hid.release_number ?? 0)
    const subclass = Number(options.subclass ?? request.subclass ?? hid.subclass ?? 0)
    const added = ok_or_error(
      await invoke('hidp_add', ctrl_fd, intr_fd, hid.report_descriptor, { name, vendor, product, version, subclass }),
      'hidp add',
    )
    if (added instanceof Error) {
      await close_fd(ctrl_fd)
      await close_fd(intr_fd)
      return added
    }
    await close_fd(ctrl_fd)
    await close_fd(intr_fd)
    const connection = {
      ...hid,
      address,
      address_type,
      name,
      vendor,
      product,
      version,
      subclass,
      connected_at: now(),
    }
    connections.set(address, connection)
    return connection
  }

  const disconnect = async (input) => {
    const request = as_input(input)
    const address = normalize_address(request.address)
    if (address === null) return new Error('bt: invalid device address')
    if (!connections.has(address)) return null
    connections.delete(address)
    if (native === null || native === undefined) return null
    const deleted = ok_or_error(await invoke('hidp_del', address), 'hidp del')
    if (deleted instanceof Error && deleted.code === DXBT.NO_DEVICE) return null
    return deleted
  }

  const disconnect_all = async () => {
    const addresses = [...connections.keys()]
    const results = await Promise.all(addresses.map((address) => disconnect(address)))
    return results.find((result) => result instanceof Error) ?? null
  }

  return {
    connect,
    disconnect,
    disconnect_all,
    cleanup: disconnect_all,
    connected: () => [...connections.keys()],
    connections: () => new Map(connections),
    find_hid_record: (address, address_type = 0) =>
      find_hid_record(normalize_address(address), address_type),
  }
}
