import { assert, test } from 'test:runner'
import {
  AVDTP_PSM,
  create_pdu_accumulator,
  create_sdp_client,
  decode_attribute_id_list,
  decode_attribute_list,
  decode_continuation,
  decode_element,
  decode_header,
  decode_pdu,
  decode_text,
  encode_attribute_id_list,
  encode_attribute_list,
  encode_continuation,
  encode_element,
  encode_pdu,
  is_a2dp_record,
  is_hfp_record,
  is_hid_record,
  parse_a2dp_record,
  parse_avrcp_record,
  parse_error_response,
  parse_hfp_record,
  parse_hid_record,
  parse_service_attribute_response,
  parse_service_search_response,
  SDP_ATTR,
  sdp_bool,
  SDP_ERROR,
  sdp_nil,
  SDP_PDU,
  sdp_sequence,
  sdp_text,
  sdp_uint,
  SDP_UUID,
  sdp_uuid,
  service_attribute_request,
  service_search_request,
} from '../src/bt/profiles/sdp/index.js'

const EMPTY = new Uint8Array(0)
const enc = new TextEncoder()
const dec = new TextDecoder()
const the_error = (error) => error

const hex = (value) => {
  const parts = value.match(/../g)
  return Uint8Array.from(parts.map((part) => Number.parseInt(part, 16)))
}
const to_hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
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
const u32be = (value) => Uint8Array.of((value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff)

await test('data element codec encodes and decodes uint, int, uuid, text, bool and sequences', () => {
  assert.deepEqual(encode_element(sdp_nil()), Uint8Array.of(0))
  assert.deepEqual(encode_element(sdp_uint(0x12)), hex('0812'))
  assert.deepEqual(encode_element(sdp_uint(0x1234)), hex('091234'))
  assert.deepEqual(encode_element(sdp_uint(0x12345678)), hex('0a12345678'))
  assert.deepEqual(encode_element(sdp_uuid(SDP_UUID.HID)), hex('191124'))
  assert.deepEqual(
    encode_element(sdp_uuid('12345678-1234-5678-9abc-def012345678')),
    hex('1c12345678123456789abcdef012345678'),
  )
  assert.deepEqual(encode_element(sdp_text('abc')), hex('2503616263'))
  assert.deepEqual(encode_element(sdp_bool(true)), hex('2801'))
  const sequence = sdp_sequence([sdp_uint(1), sdp_text('a')])
  assert.deepEqual(encode_element(sequence), hex('35050801250161'))
  const decoded = decode_element(encode_element(sequence))
  assert.equal(decoded.type, 6)
  assert.deepEqual(decoded.value, [1, enc.encode('a')])
  assert.equal(decode_text(decoded.value[1]), 'a')
  assert.equal(decode_element(hex('191124')).value, SDP_UUID.HID)
  assert.equal(decode_element(hex('0a12345678')).value, 0x12345678)
  assert.equal(decode_element(hex('0c00000000000000000000000000000001')).value, 1)
  assert.ok(decode_element(hex('0901')) instanceof Error)
  assert.ok(decode_element(hex('1801')) instanceof Error)
})

await test('PDU header is big-endian and request builders match fixed byte fixtures', () => {
  const search = service_search_request({
    tid: 0x1234,
    uuids: [SDP_UUID.HID],
    max_records: 1,
    continuation: EMPTY,
  })
  assert.equal(to_hex(search), '02123400083503191124000100')
  assert.deepEqual(decode_pdu(search), {
    pdu: SDP_PDU.SERVICE_SEARCH_REQUEST,
    tid: 0x1234,
    length: 8,
    params: hex('3503191124000100'),
  })
  const attr = service_attribute_request({
    tid: 1,
    handle: 0x00010002,
    attribute_ids: [0x0004, 0x0006],
    max_bytes: 0x0100,
    continuation: EMPTY,
  })
  assert.equal(to_hex(attr), '040001000f000100020100350609000409000600')
  assert.deepEqual(encode_continuation(Uint8Array.of(0xaa, 0xbb)), Uint8Array.of(2, 0xaa, 0xbb))
  assert.deepEqual(decode_continuation(Uint8Array.of(2, 0xaa, 0xbb)), {
    state: Uint8Array.of(0xaa, 0xbb),
    next: 3,
  })
  assert.ok(decode_continuation(Uint8Array.of(17)) instanceof Error)
  assert.ok(decode_pdu(hex('021234000801')) instanceof Error)
  assert.equal(decode_header(search).tid, 0x1234)
})

await test('PDU accumulator joins fragmented frames and rejects oversized payloads', () => {
  const frame = service_search_request({ tid: 7, uuids: [SDP_UUID.HID] })
  const accumulator = create_pdu_accumulator()
  assert.deepEqual(accumulator.push(frame.slice(0, 3)), [])
  assert.equal(accumulator.pending, 3)
  const frames = accumulator.push(frame.slice(3))
  assert.equal(frames.length, 1)
  assert.equal(frames[0].tid, 7)
  const joined = accumulator.push(concat([frame, frame]))
  assert.equal(joined.length, 2)
  const broken = create_pdu_accumulator({ max_length: 10 })
  assert.ok(broken.push(hex('0200011000')) instanceof Error)
})

await test('continuation state, error and truncated responses parse safely', () => {
  const params = concat([u16be(3), u16be(2), u32be(0x00010000), u32be(0x00010001), Uint8Array.of(2, 0xaa, 0xbb)])
  const parsed = parse_service_search_response(params)
  assert.deepEqual(parsed.handles, [0x00010000, 0x00010001])
  assert.equal(parsed.total, 3)
  assert.equal(parsed.current, 2)
  assert.deepEqual(parsed.continuation, Uint8Array.of(0xaa, 0xbb))

  const attr = parse_service_attribute_response(concat([u16be(4), hex('35010801'), Uint8Array.of(0)]))
  assert.deepEqual(attr.attribute_bytes, hex('35010801'))
  assert.equal(attr.continuation.length, 0)

  const error = parse_error_response(Uint8Array.of(0x00, 0x02, 0x61))
  assert.equal(error.code, SDP_ERROR.INVALID_SERVICE_SEARCH_PATTERN)
  assert.equal(error.name, 'InvalidServiceSearchPattern')
  assert.equal(error.info[0], 0x61)

  assert.ok(parse_service_search_response(hex('00010002')) instanceof Error)
  assert.ok(parse_service_search_response(concat([u16be(1), u16be(2)])) instanceof Error)
  assert.ok(parse_service_attribute_response(hex('0003aa')) instanceof Error)
  assert.ok(
    parse_service_attribute_response(concat([u16be(1), Uint8Array.of(0x0a), Uint8Array.of(0x02, 0xaa)])) instanceof
      Error,
  )
})

const hidReportDescriptor = Uint8Array.of(0x05, 0x01, 0x09, 0x06, 0xa1, 0x01, 0x05, 0x07, 0xc0)

const hidAttributeFixture = (() => {
  const classList = concat([Uint8Array.of(0x35, 0x03), hex('191124')])
  const l2capControl = concat([hex('3506'), hex('190100'), hex('090011')])
  const hidp = concat([hex('3503'), hex('190011')])
  const protocolList = concat([Uint8Array.of(0x35, l2capControl.length + hidp.length), l2capControl, hidp])
  const l2capInterrupt = concat([hex('3506'), hex('190100'), hex('090013')])
  const additionalDescriptor = concat([Uint8Array.of(0x35, l2capInterrupt.length + hidp.length), l2capInterrupt, hidp])
  const additionalLists = concat([Uint8Array.of(0x35, additionalDescriptor.length), additionalDescriptor])
  const profile = concat([Uint8Array.of(0x35, 0x08), hex('3506'), hex('191124'), hex('090101')])
  const descriptorText = concat([Uint8Array.of(0x25, hidReportDescriptor.length), hidReportDescriptor])
  const descriptorInner = concat([Uint8Array.of(0x35, 0x02 + descriptorText.length), hex('0822'), descriptorText])
  const descriptorList = concat([Uint8Array.of(0x35, descriptorInner.length), descriptorInner])
  const name = concat([Uint8Array.of(0x25, 8), enc.encode('Keyboard')])
  const entries = [
    [SDP_ATTR.SERVICE_CLASS_ID_LIST, classList],
    [SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST, protocolList],
    [SDP_ATTR.ADDITIONAL_PROTOCOL_DESCRIPTOR_LISTS, additionalLists],
    [SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST, profile],
    [SDP_ATTR.SERVICE_NAME, name],
    [SDP_ATTR.HID_DEVICE_RELEASE_NUMBER, hex('090100')],
    [SDP_ATTR.HID_PARSER_VERSION, hex('090111')],
    [SDP_ATTR.HID_DEVICE_SUBCLASS, hex('0801')],
    [SDP_ATTR.HID_COUNTRY_CODE, hex('0800')],
    [SDP_ATTR.HID_VIRTUAL_CABLE, hex('2801')],
    [SDP_ATTR.HID_RECONNECT_INITIATE, hex('2801')],
    [SDP_ATTR.HID_DESCRIPTOR_LIST, descriptorList],
    [SDP_ATTR.HID_PROFILE_VERSION, hex('090101')],
  ]
  return concat(entries.map(([id, value]) => concat([u16be(id), value])))
})()

await test('HID record fixture parses report descriptor, PSMs and metadata', () => {
  const attributes = decode_attribute_list(hidAttributeFixture)
  assert.ok(!(attributes instanceof Error))
  assert.equal(is_hid_record(attributes), true)
  const record = parse_hid_record(attributes)
  assert.ok(!(record instanceof Error), record?.message)
  assert.equal(record.kind, 'hid')
  assert.equal(record.control_psm, 17)
  assert.equal(record.interrupt_psm, 19)
  assert.deepEqual(record.report_descriptor, hidReportDescriptor)
  assert.equal(record.service_name, 'Keyboard')
  assert.equal(record.release_number, 0x0100)
  assert.equal(record.parser_version, 0x0111)
  assert.equal(record.subclass, 1)
  assert.equal(record.country_code, 0)
  assert.equal(record.virtual_cable, true)
  assert.equal(record.reconnect_initiate, true)
  assert.equal(record.profile_version, 0x0101)
  assert.ok(parse_a2dp_record(attributes) instanceof Error)
  const encoded = encode_attribute_list(
    new Map([
      [SDP_ATTR.SERVICE_CLASS_ID_LIST, sdp_sequence([sdp_uuid(SDP_UUID.HID)])],
    ]),
  )
  const missing = parse_hid_record(decode_attribute_list(encoded))
  assert.ok(missing instanceof Error)
  assert.match(missing.message, /report descriptor/)
})

const record_attrs = (entries) => new Map(entries.map(([id, value]) => [id, value]))
const text_bytes = (text) => enc.encode(text)

await test('A2DP, AVRCP and HFP record parsers extract roles, PSMs, channels and versions', () => {
  const a2dp = parse_a2dp_record(record_attrs([
    [SDP_ATTR.SERVICE_CLASS_ID_LIST, [SDP_UUID.AUDIO_SINK]],
    [SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST, [[SDP_UUID.L2CAP, AVDTP_PSM], [SDP_UUID.AVDTP, 0x0103]]],
    [SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST, [[SDP_UUID.A2DP, 0x0104]]],
    [SDP_ATTR.SUPPORTED_FEATURES, 0x0003],
    [SDP_ATTR.SERVICE_NAME, text_bytes('Headphones')],
  ]))
  assert.ok(!(a2dp instanceof Error), a2dp?.message)
  assert.equal(a2dp.role, 'sink')
  assert.equal(a2dp.psm, 25)
  assert.equal(a2dp.avdtp_version, 0x0103)
  assert.equal(a2dp.profile_version, 0x0104)
  assert.equal(a2dp.supported_features, 3)
  assert.equal(a2dp.service_name, 'Headphones')
  assert.equal(is_a2dp_record(record_attrs([[SDP_ATTR.SERVICE_CLASS_ID_LIST, [SDP_UUID.AUDIO_SOURCE]]])), true)

  const avrcp = parse_avrcp_record(record_attrs([
    [SDP_ATTR.SERVICE_CLASS_ID_LIST, [SDP_UUID.AVRCP, SDP_UUID.AVRCP_TARGET]],
    [SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST, [[SDP_UUID.L2CAP, 0x0017], [SDP_UUID.AVCTP, 0x0104]]],
    [SDP_ATTR.ADDITIONAL_PROTOCOL_DESCRIPTOR_LISTS, [[[SDP_UUID.L2CAP, 0x001b]]]],
    [SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST, [[SDP_UUID.AVRCP, 0x0106]]],
    [SDP_ATTR.SUPPORTED_FEATURES, 0x0020],
  ]))
  assert.ok(!(avrcp instanceof Error), avrcp?.message)
  assert.equal(avrcp.role, 'target')
  assert.equal(avrcp.psm, 23)
  assert.equal(avrcp.browsing_psm, 27)
  assert.equal(avrcp.profile_version, 0x0106)
  assert.equal(avrcp.supported_features, 0x20)

  const hfp = parse_hfp_record(record_attrs([
    [SDP_ATTR.SERVICE_CLASS_ID_LIST, [SDP_UUID.HFP]],
    [SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST, [[SDP_UUID.L2CAP, 3], [SDP_UUID.RFCOMM, 1]]],
    [SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST, [[SDP_UUID.HFP, 0x0107]]],
    [SDP_ATTR.SUPPORTED_FEATURES, 0x003f],
    [SDP_ATTR.NETWORK, 1],
  ]))
  assert.ok(!(hfp instanceof Error), hfp?.message)
  assert.equal(hfp.role, 'handsfree')
  assert.equal(hfp.psm, 3)
  assert.equal(hfp.rfcomm_channel, 1)
  assert.equal(hfp.profile_version, 0x0107)
  assert.equal(hfp.supported_features, 0x3f)
  assert.equal(hfp.network, true)
  assert.equal(is_hfp_record(record_attrs([[SDP_ATTR.SERVICE_CLASS_ID_LIST, [SDP_UUID.HFP_AG]]])), true)
})

await test('attribute id list codec handles ids and ranges', () => {
  const encoded = encode_attribute_id_list([0x0001, { start: 0x0200, end: 0x0210 }])
  const decoded = decode_attribute_id_list(encoded)
  assert.deepEqual(decoded, [{ id: 1 }, { start: 0x0200, end: 0x0210 }])
  assert.ok(decode_attribute_id_list(Uint8Array.of(0x08, 0x01)) instanceof Error)
})

const response_pdu = (pdu, tid, params) => encode_pdu({ pdu, tid, params })
const attribute_response = (tid, bytes, continuation = EMPTY) =>
  response_pdu(
    SDP_PDU.SERVICE_ATTRIBUTE_RESPONSE,
    tid,
    concat([
      u16be(bytes.length),
      bytes,
      encode_continuation(continuation),
    ]),
  )

await test('SDP client loops continuation, checks transaction ids and maps server errors', async () => {
  const attributes = decode_attribute_list(hidAttributeFixture)
  const full = encode_attribute_list(
    new Map([
      [SDP_ATTR.SERVICE_CLASS_ID_LIST, sdp_sequence([sdp_uuid(SDP_UUID.HID)])],
      [SDP_ATTR.SERVICE_NAME, sdp_text('Keyboard')],
    ]),
  )
  assert.ok(attributes instanceof Map)
  const split = 9
  const chunks = [full.slice(0, split), full.slice(split)]
  const requests = []
  const responses = [
    attribute_response(1, chunks[0], Uint8Array.of(0xaa)),
    attribute_response(2, chunks[1], EMPTY),
  ]
  const client = create_sdp_client({
    exchange: async (frame) => {
      requests.push(decode_pdu(frame))
      return responses.shift() ?? new Error('unexpected exchange')
    },
  })
  const map = await client.get_attributes({ handle: 0x00010000, attribute_ids: [0x0001, 0x0100] })
  assert.ok(map instanceof Map)
  assert.ok(map.get(SDP_ATTR.SERVICE_CLASS_ID_LIST).includes(SDP_UUID.HID))
  assert.equal(decode_text(map.get(SDP_ATTR.SERVICE_NAME)), 'Keyboard')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests.map((entry) => entry.tid), [1, 2])
  assert.equal(requests[0].pdu, SDP_PDU.SERVICE_ATTRIBUTE_REQUEST)

  const search_requests = []
  const search_responses = [
    response_pdu(
      SDP_PDU.SERVICE_SEARCH_RESPONSE,
      1,
      concat([
        u16be(2),
        u16be(1),
        u32be(0x00010000),
        encode_continuation(Uint8Array.of(1)),
      ]),
    ),
    response_pdu(
      SDP_PDU.SERVICE_SEARCH_RESPONSE,
      2,
      concat([
        u16be(2),
        u16be(1),
        u32be(0x00010001),
        encode_continuation(EMPTY),
      ]),
    ),
  ]
  const search_client = create_sdp_client({
    exchange: async (frame) => {
      search_requests.push(decode_pdu(frame))
      return search_responses.shift() ?? new Error('unexpected exchange')
    },
  })
  const found = await search_client.service_search({ uuids: [SDP_UUID.HID] })
  assert.deepEqual(found, { total: 2, handles: [0x00010000, 0x00010001] })
  assert.equal(search_requests.length, 2)

  const failing = create_sdp_client({
    exchange: async () => response_pdu(SDP_PDU.ERROR_RESPONSE, 1, Uint8Array.of(0x00, 0x02)),
  })
  const failure = await failing.service_search({ uuids: [SDP_UUID.HID] })
  assert.ok(failure instanceof Error)
  assert.equal(failure.code, 2)
  assert.equal(failure.name, 'Sdp.InvalidServiceSearchPattern')

  const mismatched = create_sdp_client({
    exchange: async () => response_pdu(SDP_PDU.SERVICE_SEARCH_RESPONSE, 99, hex('0000000000')),
  })
  const mismatch = await mismatched.service_search({ uuids: [SDP_UUID.HID] })
  assert.ok(mismatch instanceof Error)
  assert.match(mismatch.message, /transaction id/)
})

await test('SDP client decodes service search attribute responses with multiple records', async () => {
  const first = encode_attribute_list(new Map([[SDP_ATTR.SERVICE_NAME, sdp_text('A')]]))
  const second = encode_attribute_list(new Map([[SDP_ATTR.SERVICE_NAME, sdp_text('B')]]))
  const lists = concat([Uint8Array.of(0x35, first.length + second.length), first, second])
  const response = response_pdu(
    SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_RESPONSE,
    1,
    concat([u16be(lists.length), lists, encode_continuation(EMPTY)]),
  )
  const client = create_sdp_client({ exchange: async () => response })
  const records = await client.search_attributes({
    uuids: [SDP_UUID.HID],
    attribute_ids: [{ start: 0x0000, end: 0xffff }],
  })
  assert.ok(Array.isArray(records))
  assert.equal(records.length, 2)
  assert.equal(decode_text(records[0].get(SDP_ATTR.SERVICE_NAME)), 'A')
  assert.equal(decode_text(records[1].get(SDP_ATTR.SERVICE_NAME)), 'B')
  const missing = await create_sdp_client({
    exchange: async () => new Error('socket failed'),
  }).service_search({ uuids: [SDP_UUID.HID] }).catch(the_error)
  assert.ok(missing instanceof Error)
})
