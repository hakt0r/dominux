import { test, assert } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  SDP_ATTR, SDP_PDU, SDP_UUID, decode_element, decode_pdu, encode_attribute_lists, encode_continuation,
  encode_pdu, sdp_bool, sdp_sequence, sdp_text, sdp_uint, sdp_uuid,
} from '../src/bt/profiles/sdp/index.js'
import { create_hid_host, is_hid_device } from '../src/bt/profiles/hid/index.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, SETTINGS, parse_bdaddr } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { BLUEZ_NAME, DEVICE_IFACE, ERROR } from '../src/bt/dbus/names.js'

const EMPTY = new Uint8Array(0)
const enc = new TextEncoder()
const KEYBOARD = 'AA:BB:CC:DD:EE:FF'
const ADAPTER = 'BC:76:70:1A:2B:3C'
const KEYBOARD_PATH = '/org/bluez/hci0/dev_AA_BB_CC_DD_EE_FF'
const REPORT_DESCRIPTOR = Uint8Array.of(
  0x05, 0x01, 0x09, 0x02, 0xa1, 0x01, 0x09, 0x01, 0xa1, 0x00, 0x05, 0x09, 0x19, 0x01, 0x29, 0x03,
  0x15, 0x00, 0x25, 0x01, 0x95, 0x03, 0x75, 0x01, 0x81, 0x02, 0x95, 0x01, 0x75, 0x05, 0x81, 0x01,
  0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x81, 0x25, 0x7f, 0x75, 0x08, 0x95, 0x02, 0x81, 0x06,
  0xc0, 0xc0,
)

const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
const u16le = (value) => Uint8Array.of(value & 0xff, (value >>> 8) & 0xff)
const to_hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')

const hid_attributes = () => new Map([
  [SDP_ATTR.SERVICE_CLASS_ID_LIST, sdp_sequence([sdp_uuid(SDP_UUID.HID)])],
  [SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST, sdp_sequence([
    sdp_sequence([sdp_uuid(SDP_UUID.L2CAP), sdp_uint(17, 2)]),
    sdp_sequence([sdp_uuid(SDP_UUID.HIDP)]),
  ])],
  [SDP_ATTR.ADDITIONAL_PROTOCOL_DESCRIPTOR_LISTS, sdp_sequence([
    sdp_sequence([
      sdp_sequence([sdp_uuid(SDP_UUID.L2CAP), sdp_uint(19, 2)]),
      sdp_sequence([sdp_uuid(SDP_UUID.HIDP)]),
    ]),
  ])],
  [SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST, sdp_sequence([
    sdp_sequence([sdp_uuid(SDP_UUID.HID), sdp_uint(0x0101, 2)]),
  ])],
  [SDP_ATTR.SERVICE_NAME, sdp_text('Keyboard')],
  [SDP_ATTR.HID_DEVICE_RELEASE_NUMBER, sdp_uint(0x0100, 2)],
  [SDP_ATTR.HID_PARSER_VERSION, sdp_uint(0x0111, 2)],
  [SDP_ATTR.HID_DEVICE_SUBCLASS, sdp_uint(1, 1)],
  [SDP_ATTR.HID_COUNTRY_CODE, sdp_uint(0, 1)],
  [SDP_ATTR.HID_VIRTUAL_CABLE, sdp_bool(true)],
  [SDP_ATTR.HID_RECONNECT_INITIATE, sdp_bool(true)],
  [SDP_ATTR.HID_DESCRIPTOR_LIST, sdp_sequence([
    sdp_sequence([sdp_uint(0x22, 1), sdp_text(REPORT_DESCRIPTOR)]),
  ])],
  [SDP_ATTR.HID_PROFILE_VERSION, sdp_uint(0x0101, 2)],
])

const sdp_response = (tid, options = {}) => {
  if (options.error !== undefined) {
    return encode_pdu({
      pdu: SDP_PDU.ERROR_RESPONSE,
      tid,
      params: Uint8Array.of(0, options.error),
    })
  }
  const lists = encode_attribute_lists(options.empty === true ? [] : [hid_attributes()])
  return encode_pdu({
    pdu: SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_RESPONSE,
    tid,
    params: concat([u16be(lists.length), lists, encode_continuation(EMPTY)]),
  })
}

const create_fake_native = (options = {}) => {
  const calls = []
  const queued = new Map()
  let next_fd = 100
  const state = {
    fail_connect_psm: options.fail_connect_psm ?? null,
    fail_security: options.fail_security === true,
    fail_hidp_add: options.fail_hidp_add === true,
    fragment: options.fragment === true,
    sdp: options.sdp ?? {},
  }

  const enqueue = (fd, bytes) => {
    queued.set(fd, state.fragment ? [bytes.slice(0, 4), bytes.slice(4)] : [bytes])
  }

  const native = {
    calls,
    async sock_open(proto) {
      calls.push({ name: 'sock_open', proto })
      return next_fd++
    },
    async l2cap_connect(fd, address, address_type, psm, cid) {
      calls.push({ name: 'l2cap_connect', fd, address, address_type, psm, cid })
      if (state.fail_connect_psm === psm) return new Error(`connect failed on ${psm}`)
      return null
    },
    async set_security(fd, level) {
      calls.push({ name: 'set_security', fd, level })
      if (state.fail_security) return new Error('security denied')
      return null
    },
    async send(fd, bytes) {
      calls.push({ name: 'send', fd, bytes: bytes.slice() })
      const pdu = decode_pdu(bytes)
      if (pdu instanceof Error) return new Error('bad SDP request')
      if (pdu.pdu === SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_REQUEST) enqueue(fd, sdp_response(pdu.tid, state.sdp))
      return bytes.length
    },
    async recv(fd, capacity) {
      calls.push({ name: 'recv', fd, capacity })
      const chunks = queued.get(fd) ?? []
      if (chunks.length === 0) {
        const error = new Error('again')
        error.code = DXBT.AGAIN
        return error
      }
      const chunk = chunks.shift()
      if (chunk.length <= capacity) return chunk
      chunks.unshift(chunk.slice(capacity))
      return chunk.slice(0, capacity)
    },
    async close(fd) {
      calls.push({ name: 'close', fd })
      queued.delete(fd)
      return null
    },
    async hidp_add(ctrl_fd, intr_fd, descriptor, hid_options) {
      calls.push({ name: 'hidp_add', ctrl_fd, intr_fd, descriptor: descriptor.slice(), options: hid_options })
      if (state.fail_hidp_add) return new Error('hidp add failed')
      return null
    },
    async hidp_del(address) {
      calls.push({ name: 'hidp_del', address })
      return null
    },
    async dispatch() {
      return 0
    },
  }
  return native
}

await test('is_hid_device recognizes HID UUIDs, input icons and peripheral classes', () => {
  assert.equal(is_hid_device({ uuids: [SDP_UUID.HID] }), true)
  assert.equal(is_hid_device({ icon: 'input-mouse' }), true)
  assert.equal(is_hid_device({ class: 0x000580 }), true)
  assert.equal(is_hid_device({ uuids: [], icon: 'phone', class: 0x00020c }), false)
  assert.equal(is_hid_device(null), false)
})

await test('HID host queries SDP, opens PSM 17/19 with security and calls hidp_add', async () => {
  const native = create_fake_native()
  const host = create_hid_host({ native, now: () => 1000, wait: async () => {} })
  const result = await host.connect({
    address: KEYBOARD,
    address_type: 0,
    record: { name: 'Logitech', vendor_id: 0x046d, product_id: 0xc52b },
  })
  assert.ok(!(result instanceof Error), result?.message)
  assert.equal(result.address, KEYBOARD)
  assert.equal(result.control_psm, 17)
  assert.equal(result.interrupt_psm, 19)
  assert.deepEqual(result.report_descriptor, REPORT_DESCRIPTOR)
  assert.equal(result.name, 'Logitech')
  assert.equal(result.vendor, 0x046d)
  assert.equal(result.product, 0xc52b)
  assert.equal(result.version, 0x0100)
  assert.equal(result.subclass, 1)
  assert.deepEqual(host.connected(), [KEYBOARD])

  const opens = native.calls.filter((entry) => entry.name === 'sock_open')
  assert.deepEqual(opens.map((entry) => entry.proto), [DXBT.PROTO.L2CAP, DXBT.PROTO.L2CAP, DXBT.PROTO.L2CAP])
  const connects = native.calls.filter((entry) => entry.name === 'l2cap_connect')
  assert.deepEqual(connects.map((entry) => entry.psm), [1, 17, 19])
  assert.ok(connects.every((entry) => entry.address === KEYBOARD && entry.cid === 0))
  const security = native.calls.filter((entry) => entry.name === 'set_security')
  assert.deepEqual(security.map((entry) => entry.level), [DXBT.SECURITY_MEDIUM, DXBT.SECURITY_MEDIUM])
  const send = native.calls.find((entry) => entry.name === 'send')
  const request = decode_pdu(send.bytes)
  assert.equal(request.pdu, SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_REQUEST)
  assert.equal(request.tid, 1)
  assert.ok(to_hex(send.bytes).includes('191124'))
  const pattern = decode_element(request.params, 0)
  assert.deepEqual(pattern.value, [SDP_UUID.HID])

  const add = native.calls.find((entry) => entry.name === 'hidp_add')
  assert.deepEqual(add.descriptor, REPORT_DESCRIPTOR)
  assert.deepEqual(add.options, {
    name: 'Logitech', vendor: 0x046d, product: 0xc52b, version: 0x0100, subclass: 1,
  })
  const closed = native.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd)
  assert.deepEqual(closed, [100, 101, 102])
  assert.equal(connects[1].fd, 101)
  assert.equal(connects[2].fd, 102)
  assert.equal(add.ctrl_fd, 101)
  assert.equal(add.intr_fd, 102)
})

await test('HID host reassembles fragmented SDP and cleans up on failures', async () => {
  const fragmented = create_fake_native({ fragment: true })
  const host = create_hid_host({ native: fragmented, wait: async () => {} })
  const connected = await host.connect({ address: KEYBOARD })
  assert.ok(!(connected instanceof Error), connected?.message)
  assert.ok(fragmented.calls.filter((entry) => entry.name === 'recv').length >= 2)
  assert.equal(connected.name, 'Keyboard')
  assert.equal(connected.vendor, 0)

  const empty = create_fake_native({ sdp: { empty: true } })
  const missing = await create_hid_host({ native: empty, wait: async () => {} }).connect({ address: KEYBOARD })
  assert.ok(missing instanceof Error)
  assert.equal(empty.calls.some((entry) => entry.name === 'l2cap_connect' && entry.psm === 17), false)
  assert.deepEqual(empty.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [100])

  const server_error = create_fake_native({ sdp: { error: 2 } })
  const failed = await create_hid_host({ native: server_error, wait: async () => {} }).connect({ address: KEYBOARD })
  assert.ok(failed instanceof Error)
  assert.equal(failed.code, 2)

  const connect_failure = create_fake_native({ fail_connect_psm: 19 })
  const no_intr = await create_hid_host({ native: connect_failure, wait: async () => {} }).connect({ address: KEYBOARD })
  assert.ok(no_intr instanceof Error)
  assert.equal(connect_failure.calls.some((entry) => entry.name === 'hidp_add'), false)
  assert.deepEqual(connect_failure.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [100, 102, 101])

  const security_failure = create_fake_native({ fail_security: true })
  const insecure = await create_hid_host({ native: security_failure, wait: async () => {} }).connect({ address: KEYBOARD })
  assert.ok(insecure instanceof Error)
  assert.equal(security_failure.calls.some((entry) => entry.name === 'hidp_add'), false)
  assert.deepEqual(security_failure.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [100, 101])

  const hidp_failure = create_fake_native({ fail_hidp_add: true })
  const add_host = create_hid_host({ native: hidp_failure, wait: async () => {} })
  const add_failed = await add_host.connect({ address: KEYBOARD })
  assert.ok(add_failed instanceof Error)
  assert.deepEqual(add_host.connected(), [])
  assert.deepEqual(hidp_failure.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [100, 101, 102])
})

await test('HID host disconnect calls hidp_del once and disconnect_all clears every connection', async () => {
  const native = create_fake_native()
  const host = create_hid_host({ native, wait: async () => {} })
  await host.connect({ address: KEYBOARD })
  const first = await host.disconnect(KEYBOARD)
  assert.equal(first, null)
  assert.deepEqual(host.connected(), [])
  assert.equal(native.calls.filter((entry) => entry.name === 'hidp_del').length, 1)
  assert.equal(native.calls.find((entry) => entry.name === 'hidp_del').address, KEYBOARD)
  assert.equal(await host.disconnect(KEYBOARD), null)
  assert.equal(native.calls.filter((entry) => entry.name === 'hidp_del').length, 1)

  const other = '11:22:33:44:55:66'
  await host.connect({ address: KEYBOARD })
  await host.connect({ address: other })
  assert.deepEqual(host.connected().sort(), [KEYBOARD, other].sort())
  assert.equal(await host.disconnect_all(), null)
  assert.equal(native.calls.filter((entry) => entry.name === 'hidp_del').length, 3)
  assert.deepEqual(host.connected(), [])
})

const create_bus = () => {
  const sent = []
  const handlers = []
  let serial = 100
  const matches = (rule, message) =>
    (rule.type === undefined || rule.type === message.type) &&
    (rule.path === undefined || rule.path === message.path) &&
    (rule.interface === undefined || rule.interface === message.interface) &&
    (rule.member === undefined || rule.member === message.member)
  const deliver = async (message) => {
    for (const entry of [...handlers]) {
      if (matches(entry.rule, message)) await entry.handler(message)
    }
  }
  return {
    unique_name: ':1.10',
    sent,
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    send(fields) {
      sent.push(fields)
      return sent.length
    },
    emit(fields) {
      sent.push({ type: 'signal', sender: BLUEZ_NAME, ...fields })
      return sent.length
    },
    async call() {
      return []
    },
    async pump() {
      return 0
    },
    request_name() {
      return { code: 1 }
    },
    release_name() {
      return { code: 1 }
    },
    async close() {},
    async invoke(fields) {
      const my_serial = serial + 1
      serial = my_serial
      const message = {
        type: 'method_call',
        sender: ':1.50',
        path: fields.path,
        interface: fields.interface,
        member: fields.member,
        signature: fields.signature ?? '',
        body: fields.body ?? [],
        serial: my_serial,
      }
      await deliver(message)
      const reply = [...sent].reverse().find((entry) => entry.replySerial === my_serial) ?? null
      return { message, reply }
    },
  }
}

const create_fake_mgmt = () => {
  const frames = []
  const info = new Uint8Array(280)
  info.set(parse_bdaddr(ADAPTER), 0)
  const view = new DataView(info.buffer)
  info[6] = 0x0b
  view.setUint16(7, 0x000f, true)
  view.setUint32(9, 0x000fffff, true)
  view.setUint32(13, SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.BONDABLE, true)
  info.set(enc.encode('dominux'), 20)
  const reply = (opcode, index, data = EMPTY) =>
    ({ event: MGMT_EV.CMD_COMPLETE, index, opcode, status: 0, error: null, data })
  return {
    frames,
    start: () => true,
    close: () => {},
    tick: () => {},
    async request(frame) {
      const header = decode_header(frame)
      frames.push(header)
      if (header.opcode === MGMT_OP.READ_VERSION) return reply(header.opcode, header.index, Uint8Array.of(0x0b, 0, 0))
      if (header.opcode === MGMT_OP.READ_COMMANDS) return reply(header.opcode, header.index, new Uint8Array(8))
      if (header.opcode === MGMT_OP.READ_INDEX_LIST) {
        return reply(header.opcode, header.index, concat([u16le(1), u16le(0)]))
      }
      if (header.opcode === MGMT_OP.READ_INFO) return reply(header.opcode, header.index, info)
      return reply(header.opcode, header.index)
    },
  }
}

const eir_of = (name) => {
  const ad = (type, data) => Uint8Array.from([data.length + 1, type, ...data])
  return concat([ad(0x03, Uint8Array.of(0x24, 0x11)), ad(0x09, enc.encode(name))])
}

const setup_service = async ({ native = null, connect_device = null } = {}) => {
  const bus = create_bus()
  const client = create_fake_mgmt()
  const now = () => 1000
  const service = create_service({
    bus,
    client,
    store: null,
    now,
    native,
    connect_device,
    rfkill: create_rfkill({ read: () => [], now }),
  })
  assert.equal(await service.start(), true)
  await service.tick()
  service.handle_event({
    event: MGMT_EV.DEVICE_FOUND,
    index: 0,
    address: KEYBOARD,
    address_type: 0,
    rssi: -42,
    flags: 0,
    eir: eir_of('Keyboard'),
  })
  await service.tick()
  return { bus, client, service }
}

await test('Device1.Connect uses the HID profile hook and mgmt disconnect cleans it up', async () => {
  const native = create_fake_native()
  const { bus, service } = await setup_service({ native })
  const connected = await bus.invoke({
    path: KEYBOARD_PATH, interface: DEVICE_IFACE, member: 'Connect',
  })
  assert.equal(connected.reply.type, 'method_return')
  const add = native.calls.find((entry) => entry.name === 'hidp_add')
  assert.ok(add !== undefined)
  assert.equal(add.options.name, 'Keyboard')
  assert.equal(add.options.vendor, 0)
  assert.equal(service.host(0).hid !== null, true)

  service.handle_event({
    event: MGMT_EV.DEVICE_DISCONNECTED,
    index: 0,
    address: KEYBOARD,
    address_type: 0,
    reason: 0x13,
  })
  await service.tick()
  assert.equal(native.calls.filter((entry) => entry.name === 'hidp_del').length, 1)
  assert.equal(native.calls.find((entry) => entry.name === 'hidp_del').address, KEYBOARD)
  await service.stop()
})

await test('an injected connect_device takes precedence over the HID profile hook', async () => {
  const native = create_fake_native()
  const injected = []
  const { bus, service } = await setup_service({
    native,
    connect_device: async (request) => {
      injected.push(request)
      return null
    },
  })
  const connected = await bus.invoke({
    path: KEYBOARD_PATH, interface: DEVICE_IFACE, member: 'Connect',
  })
  assert.equal(connected.reply.type, 'method_return')
  assert.equal(injected.length, 1)
  assert.equal(injected[0].address, KEYBOARD)
  assert.equal(native.calls.some((entry) => entry.name === 'sock_open'), false)
  assert.equal(native.calls.some((entry) => entry.name === 'hidp_add'), false)
  await service.stop()
})

await test('an unknown Device1 path is rejected without invoking HID', async () => {
  const native = create_fake_native()
  const { bus, service } = await setup_service({ native })
  const missing = await bus.invoke({
    path: '/org/bluez/hci0/dev_00_00_00_00_00_00', interface: DEVICE_IFACE, member: 'Connect',
  })
  assert.equal(missing.reply.type, 'error')
  assert.equal(missing.reply.errorName, ERROR.UnknownObject)
  assert.equal(native.calls.length, 0)
  await service.stop()
})
