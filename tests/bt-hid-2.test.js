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
await test('Device1.Connect uses the HID profile hook and mgmt disconnect cleans it up', async () => {
  const native = create_fake_native()
  const { bus, service } = await setup_service({ native })
  const connected = await bus.invoke({
    path: KEYBOARD_PATH,
    interface: DEVICE_IFACE,
    member: 'Connect',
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
    path: KEYBOARD_PATH,
    interface: DEVICE_IFACE,
    member: 'Connect',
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
    path: '/org/bluez/hci0/dev_00_00_00_00_00_00',
    interface: DEVICE_IFACE,
    member: 'Connect',
  })
  assert.equal(missing.reply.type, 'error')
  assert.equal(missing.reply.errorName, ERROR.UnknownObject)
  assert.equal(native.calls.length, 0)
  await service.stop()
})
