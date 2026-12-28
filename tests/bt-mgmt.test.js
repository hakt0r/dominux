import { test, assert } from 'test:runner'
import {
  HCI_DEV_NONE, MGMT_HDR_SIZE, MGMT_INDEX_NONE, create_accumulator, decode_frame,
  decode_header, encode_frame, encode_header,
} from '../src/bt/mgmt/codec.js'
import {
  DISCOV_TYPE, IO_CAPABILITY, MGMT_OP, add_device, add_uuid, cancel_pair_device,
  disconnect, expire_requests, get_connections, load_irks, load_link_keys, load_long_term_keys,
  match_reply, pair_device, pin_code_neg_reply, pin_code_reply, read_commands, read_index_list,
  read_info, read_version, remove_device, remove_uuid, request_key, set_bondable, set_connectable,
  set_dev_class, set_device_id, set_discoverable, set_io_capability, set_le, set_local_name,
  set_powered, set_privacy, set_scan_params, set_ssp, set_static_address, start_discovery,
  stop_discovery, unpair_device, user_confirm_neg_reply, user_confirm_reply, user_passkey_neg_reply,
  user_passkey_reply,
} from '../src/bt/mgmt/ops.js'
import {
  ADDRESS_TYPE, MGMT_EV, SETTINGS, STATUS, decode_event, decode_raw_event, format_bdaddr,
  parse_bdaddr, status_error,
} from '../src/bt/mgmt/events.js'

const ADDR = 'AA:BB:CC:DD:EE:FF'
const ADDR2 = '11:22:33:44:55:66'
const B = (...values) => Uint8Array.from(values)
const hex = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
const range16 = (start = 0) => Uint8Array.from({ length: 16 }, (_, index) => start + index)
const addr_info = (address, type = 0) => [...parse_bdaddr(address), type]

await test('mgmt header encodes and decodes litle-endian opcode, index and length', () => {
  const header = encode_header({ opcode: 0x0001, index: MGMT_INDEX_NONE, length: 3 })
  assert.equal(hex(header), '0100ffff0300')
  assert.equal(MGMT_HDR_SIZE, 6)
  assert.equal(HCI_DEV_NONE, 0xffff)
  assert.deepEqual(decode_header(header), { opcode: 1, index: 0xffff, length: 3 })
  assert.ok(decode_header(B(1, 2)) instanceof Error)
  assert.ok(decode_header('nope') instanceof Error)
  assert.throws(() => encode_header({ opcode: 0x10000, index: 0, length: 0 }))
})

await test('mgmt frame encodes, decodes and rejects a length mismatch', () => {
  const frame = encode_frame({ opcode: 5, index: 2, payload: B(1) })
  assert.equal(hex(frame), '05000200010001')
  assert.deepEqual(decode_frame(frame), { opcode: 5, index: 2, payload: B(1) })
  assert.ok(decode_frame(B(5, 0, 2, 0, 2, 0, 1)) instanceof Error)
  assert.ok(decode_frame('nope') instanceof Error)
})

await test('mgmt accumulator joins partial chunks and yields complete frames', () => {
  const first = encode_frame({ opcode: 1, index: 0xffff, payload: B(0x01, 0x02) })
  const second = encode_frame({ opcode: 6, index: 0, payload: B(0xaa, 0xbb, 0xcc) })
  const joined = Uint8Array.from([...first, ...second])
  const accumulator = create_accumulator()
  assert.deepEqual(accumulator.push(joined.slice(0, 3)), [])
  assert.equal(accumulator.pending, 3)
  assert.deepEqual(accumulator.push(joined.slice(3, 7)), [])
  const first_frames = accumulator.push(joined.slice(7, 10))
  assert.deepEqual(first_frames, [{ opcode: 1, index: 0xffff, payload: B(0x01, 0x02) }])
  assert.equal(accumulator.pending, 2)
  const frames = accumulator.push(joined.slice(10))
  assert.deepEqual(frames, [{ opcode: 6, index: 0, payload: B(0xaa, 0xbb, 0xcc) }])
  assert.equal(accumulator.pending, 0)
})

await test('mgmt accumulator bounds errors on bad input and oversized payloads', () => {
  const accumulator = create_accumulator({ max_payload: 2 })
  const oversized = encode_frame({ opcode: 1, index: 0, payload: B(1, 2, 3) })
  assert.ok(accumulator.push(oversized) instanceof Error)
  assert.ok(accumulator.push('nope') instanceof Error)
  assert.deepEqual(accumulator.push(new Uint8Array(0)), [])
  const reset = create_accumulator()
  reset.push(B(1, 0))
  reset.reset()
  assert.equal(reset.pending, 0)
})

await test('read and settings opcode builders emit exact frames', () => {
  assert.equal(hex(read_version()), '0100ffff0000')
  assert.equal(hex(read_commands()), '0200ffff0000')
  assert.equal(hex(read_index_list()), '0300ffff0000')
  assert.equal(hex(read_info(2)), '040002000000')
  assert.equal(hex(set_powered(0, true)), '05000000010001')
  assert.equal(hex(set_powered(0, false)), '05000000010000')
  assert.equal(hex(set_discoverable(2, true, 180)), '06000200030001b400')
  assert.equal(hex(set_connectable(0, true)), '07000000010001')
  assert.equal(hex(set_bondable(0, false)), '09000000010000')
  assert.equal(hex(set_ssp(0, true)), '0b000000010001')
  assert.equal(hex(set_le(0, true)), '0d000000010001')
  assert.equal(hex(set_io_capability(1)), '18000100010004')
  assert.equal(hex(set_io_capability(1, IO_CAPABILITY.NO_INPUT_NO_OUTPUT)), '18000100010003')
  assert.equal(hex(set_dev_class(0, 0x02, 0x14)), '0e00000002000214')
  assert.equal(set_local_name(0, 'dominux', 'dom').length, 6 + 260)
  assert.equal(hex(set_local_name(0, 'a', 'b').slice(6, 9)), '610000')
  const privacy = set_privacy(0, true, range16(0x10))
  assert.equal(privacy.length, 6 + 17)
  assert.equal(privacy[6], 1)
  assert.equal(hex(privacy.slice(7)), hex(range16(0x10)))
  assert.equal(hex(set_static_address(0, ADDR2)), '2b0000000600665544332211')
  assert.equal(hex(set_scan_params(0, { interval: 0x0010, window: 0x0005 })), '2c000000040010000500')
  assert.equal(hex(set_device_id(0, { source: 1, vendor: 0x000f, product: 0x1234, version: 0x0100 })),
    '28000000080001000f0034120001')
})

await test('UUID, discovery and device cache builders emit exact frames', () => {
  const uuid = range16()
  assert.equal(hex(add_uuid(1, uuid, 0x0b)), `100001001100${hex(uuid)}0b`)
  assert.equal(hex(remove_uuid(1, uuid)), `110001001000${hex(uuid)}`)
  assert.equal(hex(start_discovery(0, DISCOV_TYPE.BREDR)), '23000000010001')
  assert.equal(hex(start_discovery(0, DISCOV_TYPE.LE)), '23000000010006')
  assert.equal(hex(start_discovery(0)), '23000000010007')
  assert.equal(hex(stop_discovery(0, DISCOV_TYPE.LE)), '24000000010006')
  assert.equal(hex(disconnect(3, ADDR2)), `140003000700${addr_info(ADDR2).map((b) => b.toString(16).padStart(2, '0')).join('')}`)
  assert.equal(hex(get_connections(0)), '150000000000')
  assert.equal(hex(add_device(0, ADDR2, ADDRESS_TYPE.LE_PUBLIC, 1)), `330000000800${hex(Uint8Array.from([...addr_info(ADDR2, 1), 1]))}`)
  assert.equal(hex(remove_device(0, ADDR2)), `340000000700${hex(Uint8Array.from(addr_info(ADDR2)))}`)
})

await test('key loading builders match packed mgmt structures', () => {
  const key = range16(0x20)
  const link = load_link_keys(0, [{ address: ADDR, type: 5, key, pin_len: 4 }], true)
  assert.equal(link[0], 0x12)
  assert.equal(link[4] | (link[5] << 8), 3 + 25)
  assert.equal(hex(link.slice(6, 9)), '010100')
  assert.equal(hex(link.slice(9, 16)), hex(Uint8Array.from(addr_info(ADDR))))
  assert.equal(link[16], 5)
  assert.equal(hex(link.slice(17, 33)), hex(key))
  assert.equal(link[33], 4)

  const ltk = load_long_term_keys(1, [{
    address: ADDR2, address_type: 1, type: 1, initiator: 1, enc_size: 16, ediv: 0x1234,
    rand: 0x1122334455667788n, key,
  }])
  assert.equal(ltk[0], 0x13)
  assert.equal(ltk[2], 1)
  assert.equal(ltk[4] | (ltk[5] << 8), 2 + 36)
  assert.equal(hex(ltk.slice(6, 8)), '0100')
  assert.equal(hex(ltk.slice(8, 15)), '66554433221101')
  assert.equal(hex(ltk.slice(15, 18)), '010110')
  assert.equal(hex(ltk.slice(18, 20)), '3412')
  assert.equal(hex(ltk.slice(20, 28)), '8877665544332211')
  assert.equal(hex(ltk.slice(28, 44)), hex(key))

  const irks = load_irks(0, [{ address: ADDR2, address_type: 0, key }])
  assert.equal(irks[0], 0x30)
  assert.equal(irks[4] | (irks[5] << 8), 2 + 23)
  assert.equal(hex(irks.slice(6, 8)), '0100')
  assert.equal(hex(irks.slice(8, 31)), hex(Uint8Array.from([...addr_info(ADDR2), ...key])))
})

await test('pairing builders emit address info and passkeys in the kernel layout', () => {
  const pair = pair_device(0, ADDR)
  assert.equal(hex(pair), `190000000800${hex(Uint8Array.from([...addr_info(ADDR), 4]))}`)
  assert.equal(hex(cancel_pair_device(0, ADDR, ADDRESS_TYPE.LE_PUBLIC)),
    `1a0000000700${hex(Uint8Array.from(addr_info(ADDR, 1)))}`)
  assert.equal(hex(unpair_device(0, ADDR, 0, true)), `1b0000000800${hex(Uint8Array.from([...addr_info(ADDR), 1]))}`)
  assert.equal(hex(unpair_device(0, ADDR, 0, false)), `1b0000000800${hex(Uint8Array.from([...addr_info(ADDR), 0]))}`)

  const pin = pin_code_reply(0, ADDR, '1234')
  assert.equal(pin[4] | (pin[5] << 8), 24)
  assert.equal(hex(pin.slice(6, 13)), hex(Uint8Array.from(addr_info(ADDR))))
  assert.equal(pin[13], 4)
  assert.equal(hex(pin.slice(14, 18)), '31323334')
  assert.equal(hex(pin.slice(18, 30)), '0'.repeat(24))
  assert.equal(hex(pin_code_neg_reply(0, ADDR)), `170000000700${hex(Uint8Array.from(addr_info(ADDR)))}`)

  assert.equal(hex(user_confirm_reply(0, ADDR)), `1c0000000700${hex(Uint8Array.from(addr_info(ADDR)))}`)
  assert.equal(hex(user_confirm_neg_reply(0, ADDR)), `1d0000000700${hex(Uint8Array.from(addr_info(ADDR)))}`)
  assert.equal(hex(user_passkey_reply(0, ADDR, 123456)), `1e0000000b00${hex(Uint8Array.from([...addr_info(ADDR), 0x40, 0xe2, 0x01, 0x00]))}`)
  assert.equal(hex(user_passkey_neg_reply(0, ADDR)), `1f0000000700${hex(Uint8Array.from(addr_info(ADDR)))}`)
})

await test('builders reject invalid addresses, keys, PINs and indexes', () => {
  assert.throws(() => pair_device(0, 'not-an-address'))
  assert.throws(() => add_uuid(0, new Uint8Array(15)))
  assert.throws(() => pin_code_reply(0, ADDR, '12345678901234567'))
  assert.throws(() => pin_code_reply(0, ADDR, ''))
  assert.throws(() => set_powered(0x10000, true))
  assert.throws(() => load_link_keys(0, [{ address: ADDR, key: new Uint8Array(15) }]))
  assert.throws(() => load_irks(0, 'nope'))
})

await test('request/reply matching checks opcode, index and timeout purely', () => {
  const request = { opcode: MGMT_OP.SET_POWERED, index: 0, sent_at: 1000, timeout_ms: 500 }
  const reply = { event: MGMT_EV.CMD_COMPLETE, index: 0, opcode: MGMT_OP.SET_POWERED, status: 0, error: null, data: B() }
  assert.equal(request_key(MGMT_OP.SET_POWERED, 3), 0x00050003)
  assert.equal(match_reply(request, reply, 1200), true)
  assert.equal(match_reply(request, reply, 1501), false)
  assert.equal(match_reply(request, { ...reply, index: 1 }, 1200), false)
  assert.equal(match_reply(request, { ...reply, opcode: MGMT_OP.SET_LE }, 1200), false)
  assert.equal(match_reply(request, { event: MGMT_EV.NEW_SETTINGS, index: 0 }, 1200), false)
  assert.equal(match_reply(null, reply, 1200), false)
  const expired = expire_requests([request, { ...request, sent_at: 1300 }], 1600, 500)
  assert.equal(expired.length, 1)
  assert.equal(expired[0].sent_at, 1000)
})

await test('command complete and status events decode opcode, status and error names', () => {
  const complete = decode_event(MGMT_EV.CMD_COMPLETE, 1, B(0x04, 0x00, 0x00, 0x01, 0x0c))
  assert.equal(complete.event, MGMT_EV.CMD_COMPLETE)
  assert.equal(complete.index, 1)
  assert.equal(complete.opcode, MGMT_OP.READ_INFO)
  assert.equal(complete.status, STATUS.SUCCESS)
  assert.equal(complete.error, null)
  assert.deepEqual(complete.data, B(0x01, 0x0c))

  const status = decode_event(MGMT_EV.CMD_STATUS, 0, B(0x05, 0x00, STATUS.REJECTED))
  assert.equal(status.event, MGMT_EV.CMD_STATUS)
  assert.equal(status.opcode, MGMT_OP.SET_POWERED)
  assert.equal(status.status, STATUS.REJECTED)
  assert.equal(status.error, 'org.bluez.Error.Rejected')
  assert.equal(status_error(STATUS.TIMEOUT), 'org.bluez.Error.Failed')
  assert.equal(status_error(STATUS.RFKILLED), 'org.bluez.Error.NotReady')
  assert.equal(status_error(STATUS.SUCCESS), null)

  const raw = decode_raw_event(B(0x02, 0x00, 0x03, 0x00, 0x03, 0x00, 0x05, 0x00, 0x0b))
  assert.equal(raw.index, 3)
  assert.equal(raw.error, 'org.bluez.Error.Rejected')
  assert.ok(decode_raw_event(B(0x02, 0x00)) instanceof Error)
})

await test('controller, index, settings and key events decode fixed layouts', () => {
  const broken = decode_event(MGMT_EV.CONTROLLER_ERROR, 0, B(0x04))
  assert.equal(broken.error_code, 4)
  assert.deepEqual(decode_event(MGMT_EV.INDEX_ADDED, 2, B()), { event: MGMT_EV.INDEX_ADDED, index: 2 })
  const settings = SETTINGS.POWERED | SETTINGS.CONNECTABLE | SETTINGS.LE
  const settings_event = decode_event(MGMT_EV.NEW_SETTINGS, 0, B(settings & 0xff, (settings >> 8) & 0xff, 0, 0))
  assert.equal(settings_event.settings, settings)

  const key = range16(0x40)
  const link_payload = B(1, ...addr_info(ADDR), 5, ...key, 4)
  const link = decode_event(MGMT_EV.NEW_LINK_KEY, 0, link_payload)
  assert.equal(link.store_hint, true)
  assert.equal(link.key.address, ADDR)
  assert.equal(link.key.address_type, ADDRESS_TYPE.BREDR)
  assert.equal(link.key.type, 5)
  assert.deepEqual(link.key.key, key)
  assert.equal(link.key.pin_len, 4)

  const ltk_payload = B(0, ...addr_info(ADDR2, 1), 1, 1, 16, 0x34, 0x12, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11, ...key)
  const ltk = decode_event(MGMT_EV.NEW_LONG_TERM_KEY, 1, ltk_payload)
  assert.equal(ltk.store_hint, false)
  assert.equal(ltk.key.address, ADDR2)
  assert.equal(ltk.key.address_type, 1)
  assert.equal(ltk.key.type, 1)
  assert.equal(ltk.key.initiator, 1)
  assert.equal(ltk.key.enc_size, 16)
  assert.equal(ltk.key.ediv, 0x1234)
  assert.equal(ltk.key.rand, 0x1122334455667788n)
  assert.deepEqual(ltk.key.key, key)

  const irk_payload = B(1, ...parse_bdaddr(ADDR2), ...addr_info(ADDR), ...key)
  const irk = decode_event(MGMT_EV.NEW_IRK, 0, irk_payload)
  assert.equal(irk.store_hint, true)
  assert.equal(irk.rpa, ADDR2)
  assert.equal(irk.irk.address, ADDR)
  assert.deepEqual(irk.irk.key, key)

  const csrk_payload = B(1, ...addr_info(ADDR2), 2, ...key)
  const csrk = decode_event(MGMT_EV.NEW_CSRK, 0, csrk_payload)
  assert.equal(csrk.store_hint, true)
  assert.equal(csrk.key.address, ADDR2)
  assert.equal(csrk.key.type, 2)
  assert.deepEqual(csrk.key.key, key)
})

await test('connection, discovery and prompt events decode fixed layouts', () => {
  const eir = B(0x02, 0x01, 0x06)
  const connected = decode_event(MGMT_EV.DEVICE_CONNECTED, 0, Uint8Array.from([...addr_info(ADDR2, 1), 1, 0, 0, 0, 3, 0, ...eir]))
  assert.equal(connected.address, ADDR2)
  assert.equal(connected.address_type, 1)
  assert.equal(connected.flags, 1)
  assert.deepEqual(connected.eir, eir)

  const disconnected = decode_event(MGMT_EV.DEVICE_DISCONNECTED, 0, B(...addr_info(ADDR), 3))
  assert.equal(disconnected.address, ADDR)
  assert.equal(disconnected.reason, 3)

  const failed = decode_event(MGMT_EV.CONNECT_FAILED, 0, B(...addr_info(ADDR), STATUS.AUTH_FAILED))
  assert.equal(failed.error, 'org.bluez.Error.NotAuthorized')
  const auth = decode_event(MGMT_EV.AUTH_FAILED, 0, B(...addr_info(ADDR), STATUS.TIMEOUT))
  assert.equal(auth.status, STATUS.TIMEOUT)
  assert.equal(auth.error, 'org.bluez.Error.Failed')

  const pin = decode_event(MGMT_EV.PIN_CODE_REQUEST, 0, B(...addr_info(ADDR), 1))
  assert.equal(pin.address, ADDR)
  assert.equal(pin.secure, true)
  const confirm = decode_event(MGMT_EV.USER_CONFIRM_REQUEST, 0, B(...addr_info(ADDR), 1, 0x40, 0xe2, 0x01, 0x00))
  assert.equal(confirm.confirm_hint, 1)
  assert.equal(confirm.value, 123456)
  const passkey_request = decode_event(MGMT_EV.USER_PASSKEY_REQUEST, 0, Uint8Array.from(addr_info(ADDR)))
  assert.equal(passkey_request.address, ADDR)
  assert.equal(passkey_request.address_type, 0)

  const found = decode_event(MGMT_EV.DEVICE_FOUND, 1, B(...addr_info(ADDR2, 1), 0xd8, 0x21, 0, 0, 0, 3, 0, ...eir))
  assert.equal(found.address, ADDR2)
  assert.equal(found.rssi, -40)
  assert.equal(found.flags, 0x21)
  assert.deepEqual(found.eir, eir)
  const discovered = decode_event(MGMT_EV.DISCOVERING, 0, B(DISCOV_TYPE.LE, 1))
  assert.deepEqual(discovered, { event: MGMT_EV.DISCOVERING, index: 0, type: DISCOV_TYPE.LE, discovering: true })

  const notify = decode_event(MGMT_EV.PASSKEY_NOTIFY, 0, B(...addr_info(ADDR), 0x40, 0xe2, 0x01, 0x00, 3))
  assert.equal(notify.passkey, 123456)
  assert.equal(notify.entered, 3)

  for (const event of [MGMT_EV.DEVICE_BLOCKED, MGMT_EV.DEVICE_UNBLOCKED, MGMT_EV.DEVICE_UNPAIRED, MGMT_EV.DEVICE_REMOVED]) {
    const decoded = decode_event(event, 0, Uint8Array.from(addr_info(ADDR2)))
    assert.equal(decoded.address, ADDR2, `event 0x${event.toString(16)}`)
  }
  const added = decode_event(MGMT_EV.DEVICE_ADDED, 0, B(...addr_info(ADDR2), 1))
  assert.equal(added.action, 1)
})

await test('event decoders return bounds-safe error values for truncated and unknown frames', () => {
  assert.ok(decode_event(MGMT_EV.CMD_COMPLETE, 0, B(1, 0)) instanceof Error)
  assert.ok(decode_event(MGMT_EV.NEW_LINK_KEY, 0, B(1, 2, 3)) instanceof Error)
  assert.ok(decode_event(MGMT_EV.DEVICE_FOUND, 0, B(...addr_info(ADDR), 0)) instanceof Error)
  assert.ok(decode_event(MGMT_EV.DEVICE_FOUND, 0, B(...addr_info(ADDR), 0, 0, 0, 0, 0, 4, 0, 1, 2)) instanceof Error)
  assert.ok(decode_event(0xffff, 0, B()) instanceof Error)
  assert.ok(decode_event(MGMT_EV.NEW_SETTINGS, 0, 'nope') instanceof Error)
  assert.ok(decode_event('x', 0, B()) instanceof Error)
  assert.ok(format_bdaddr(B(1, 2, 3)) instanceof Error)
  assert.ok(parse_bdaddr('ZZ:00:00:00:00:00') instanceof Error)
})

await test('BD_ADDR conversion flips byte order and round-trips text', () => {
  const wire = parse_bdaddr('AA:BB:CC:DD:EE:FF')
  assert.deepEqual([...wire], [0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa])
  assert.equal(format_bdaddr(wire), 'AA:BB:CC:DD:EE:FF')
  assert.equal(format_bdaddr(parse_bdaddr('00:11:22:33:44:55')), '00:11:22:33:44:55')
  assert.deepEqual([...parse_bdaddr('aa:bb:cc:dd:ee:ff')], [...wire])
})
