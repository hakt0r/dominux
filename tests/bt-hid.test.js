import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  decode_element,
  decode_pdu,
  encode_attribute_lists,
  encode_continuation,
  encode_pdu,
  SDP_ATTR,
  sdp_bool,
  SDP_PDU,
  sdp_sequence,
  sdp_text,
  sdp_uint,
  SDP_UUID,
  sdp_uuid,
} from '../src/bt/profiles/sdp/index.js'
import { create_hid_host, is_hid_device } from '../src/bt/profiles/hid/index.js'
import { create_service } from '../src/bt/service.js'
import { create_rfkill } from '../src/bt/rfkill.js'
import { decode_header } from '../src/bt/mgmt/codec.js'
import { MGMT_EV, parse_bdaddr, SETTINGS } from '../src/bt/mgmt/events.js'
import { MGMT_OP } from '../src/bt/mgmt/ops.js'
import { BLUEZ_NAME, DEVICE_IFACE, ERROR } from '../src/bt/dbus/names.js'
import {
  ADAPTER,
  concat,
  create_bus,
  create_fake_mgmt,
  create_fake_native,
  eir_of,
  EMPTY,
  enc,
  hid_attributes,
  KEYBOARD,
  KEYBOARD_PATH,
  REPORT_DESCRIPTOR,
  sdp_response,
  setup_service,
  to_hex,
  u16be,
  u16le,
} from './bt-hid-helpers.js'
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
    name: 'Logitech',
    vendor: 0x046d,
    product: 0xc52b,
    version: 0x0100,
    subclass: 1,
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
  const no_intr = await create_hid_host({ native: connect_failure, wait: async () => {} }).connect({
    address: KEYBOARD,
  })
  assert.ok(no_intr instanceof Error)
  assert.equal(connect_failure.calls.some((entry) => entry.name === 'hidp_add'), false)
  assert.deepEqual(connect_failure.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [
    100,
    102,
    101,
  ])

  const security_failure = create_fake_native({ fail_security: true })
  const insecure = await create_hid_host({ native: security_failure, wait: async () => {} }).connect({
    address: KEYBOARD,
  })
  assert.ok(insecure instanceof Error)
  assert.equal(security_failure.calls.some((entry) => entry.name === 'hidp_add'), false)
  assert.deepEqual(security_failure.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [
    100,
    101,
  ])

  const hidp_failure = create_fake_native({ fail_hidp_add: true })
  const add_host = create_hid_host({ native: hidp_failure, wait: async () => {} })
  const add_failed = await add_host.connect({ address: KEYBOARD })
  assert.ok(add_failed instanceof Error)
  assert.deepEqual(add_host.connected(), [])
  assert.deepEqual(hidp_failure.calls.filter((entry) => entry.name === 'close').map((entry) => entry.fd), [
    100,
    101,
    102,
  ])
})
