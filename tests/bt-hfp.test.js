import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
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
import {
  create_at_parser,
  create_hfp_audio,
  create_hfp_host,
  create_hfp_session,
  create_msbc_codec,
  encode_command,
  encode_response,
  encode_result,
  HFP_CODEC,
  HFP_DEFERRED,
  is_hfp_device,
  parse_line,
} from '../src/bt/profiles/hfp/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'

const EMPTY = new Uint8Array(0)
const enc = new TextEncoder()
const dec = new TextDecoder()
const HEAD_ADDRESS = 'AA:BB:CC:DD:EE:FF'
const u16be = (value) => Uint8Array.of((value >>> 8) & 0xff, value & 0xff)
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
const wait_for = async (predicate, timeout = 1000) => {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeout) throw new Error('condition timed out')
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

const hfp_attributes = () =>
  new Map([
    [SDP_ATTR.SERVICE_CLASS_ID_LIST, sdp_sequence([sdp_uuid(SDP_UUID.HFP)])],
    [
      SDP_ATTR.PROTOCOL_DESCRIPTOR_LIST,
      sdp_sequence([
        sdp_sequence([sdp_uuid(SDP_UUID.L2CAP), sdp_uint(3, 2)]),
        sdp_sequence([sdp_uuid(SDP_UUID.RFCOMM), sdp_uint(1, 1)]),
      ]),
    ],
    [
      SDP_ATTR.BLUETOOTH_PROFILE_DESCRIPTOR_LIST,
      sdp_sequence([
        sdp_sequence([sdp_uuid(SDP_UUID.HFP), sdp_uint(0x0107, 2)]),
      ]),
    ],
    [SDP_ATTR.SUPPORTED_FEATURES, sdp_uint(0x003f, 2)],
    [SDP_ATTR.NETWORK, sdp_bool(true)],
    [SDP_ATTR.SERVICE_NAME, sdp_text('Headset')],
  ])

const sdp_response = (tid) => {
  const lists = encode_attribute_lists([hfp_attributes()])
  return encode_pdu({
    pdu: SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_RESPONSE,
    tid,
    params: concat([u16be(lists.length), lists, encode_continuation(EMPTY)]),
  })
}

const create_fake_native = () => {
  const calls = []
  const queued = new Map()
  let next_fd = 200
  const native = {
    calls,
    async sock_open(proto) {
      calls.push({ name: 'sock_open', proto })
      return next_fd++
    },
    async l2cap_connect(fd, address, address_type, psm, cid) {
      calls.push({ name: 'l2cap_connect', fd, address, address_type, psm, cid })
      return null
    },
    async rfcomm_connect(fd, address, channel) {
      calls.push({ name: 'rfcomm_connect', fd, address, channel })
      return null
    },
    async sco_connect(fd, address) {
      calls.push({ name: 'sco_connect', fd, address })
      return null
    },
    async set_security(fd, level) {
      calls.push({ name: 'set_security', fd, level })
      return null
    },
    async send(fd, bytes) {
      calls.push({ name: 'send', fd, bytes: bytes.slice() })
      const text = dec.decode(bytes)
      if (text.startsWith('AT')) {
        calls.push({ name: 'at', fd, text })
        return bytes.length
      }
      const pdu = decode_pdu(bytes)
      if (!(pdu instanceof Error) && pdu.pdu === SDP_PDU.SERVICE_SEARCH_ATTRIBUTE_REQUEST) {
        queued.set(fd, [sdp_response(pdu.tid)])
      }
      return bytes.length
    },
    async recv(fd, capacity) {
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
    async dispatch() {
      return 0
    },
  }
  return native
}

const fake_sound = () => {
  const events = []
  return {
    events,
    async register_endpoint(record) {
      events.push({ kind: 'register', record })
      return { endpoint: record.nodeName }
    },
    async unregister_endpoint(record) {
      events.push({ kind: 'unregister', record })
      return null
    },
    async set_volume(record, milli, volume) {
      events.push({ kind: 'volume', record, milli, volume })
      return null
    },
  }
}

await test('HFP AT codec encodes commands and parses responses, CIND definitions and CIEV events', () => {
  assert.equal(encode_command('+BRSF', [63]), 'AT+BRSF=63\r')
  assert.equal(encode_command('A'), 'ATA\r')
  assert.equal(encode_command('D', ['>12345']), 'ATD>12345\r')
  assert.equal(encode_command('+CIND?', []), 'AT+CIND?\r')
  assert.equal(encode_response('+CIEV', [2, 1]), '+CIEV: 2,1\r\n')
  assert.equal(encode_result('OK'), 'OK\r\n')

  const brsf = parse_line('+BRSF: 63')
  assert.deepEqual({ kind: brsf.kind, name: brsf.name, args: brsf.args }, {
    kind: 'response',
    name: '+BRSF',
    args: [63],
  })
  const cind = parse_line('+CIND: ("service",(0-1)),("call",(0-1)),("battchg",(0-5))')
  assert.equal(cind.definitions.length, 3)
  assert.deepEqual(cind.definitions[0], { name: 'service', min: 0, max: 1 })
  assert.equal(cind.definitions[2].name, 'battchg')
  const values = parse_line('+CIND: 1,0,4')
  assert.deepEqual(values.args, [1, 0, 4])
  assert.deepEqual(parse_line('AT+CHUP'), { kind: 'command', name: '+CHUP', args: [], query: false, raw: 'AT+CHUP' })
  assert.equal(parse_line('AT+CMER=3,0,0,1').args.join(','), '3,0,0,1')
  assert.deepEqual({ name: parse_line('AT+CIND=?').name, test: parse_line('AT+CIND=?').test }, {
    name: '+CIND',
    test: true,
  })
  assert.deepEqual(parse_line('ATD>5551234').args, ['>5551234'])
  assert.equal(parse_line('OK').status, 'OK')
  assert.equal(parse_line(''), null)

  const parser = create_at_parser()
  assert.deepEqual(parser.push('AT+CHU'), [])
  const messages = parser.push('P\r\nOK\r\n')
  assert.deepEqual(messages.map((entry) => entry.kind), ['command', 'result'])
  assert.equal(messages[0].name, '+CHUP')
  assert.equal(parser.pending, '')
})

const peer_script = (peer, received) => {
  let buffer = ''
  peer.on_data((chunk) => {
    buffer += dec.decode(chunk)
    const lines = buffer.split(/\r\n|\r|\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      if (line === '') continue
      received.push(line)
      const reply = (text) => peer.send(enc.encode(text))
      if (line.startsWith('AT+BRSF=')) void reply('\r\n+BRSF: 63\r\nOK\r\n')
      else if (line === 'AT+CIND=?') {
        void reply('\r\n+CIND: ("service",(0-1)),("call",(0-1)),("callsetup",(0-3)),("battchg",(0-5))\r\nOK\r\n')
      } else if (line === 'AT+CIND?') void reply('\r\n+CIND: 1,0,0,4\r\nOK\r\n')
      else if (line.startsWith('AT+CMER=')) void reply('\r\nOK\r\n')
      else if (line.startsWith('AT+VGS=')) void reply('\r\n+VGS: 5\r\nOK\r\n')
      else if (line.startsWith('AT+BCS=')) void reply('\r\n+BCS: 2\r\nOK\r\n')
      else if (line.startsWith('AT+CHUP')) void reply('\r\nOK\r\n')
    }
  })
}

await test('HFP session performs the AT handshake, tracks indicators, volume and codec', async () => {
  const [left, right] = create_memory_channel_pair()
  const received = []
  const events = []
  peer_script(right, received)
  const session = create_hfp_session({
    role: 'audio_gateway',
    channel: left,
    on_event: (event) => events.push(event),
  })
  await session.start()
  await wait_for(() => session.state === 'ready')
  assert.deepEqual(session.definitions.map((entry) => entry.name), ['service', 'call', 'callsetup', 'battchg'])
  assert.deepEqual(session.indicators, { service: 1, call: 0, callsetup: 0, battchg: 4 })
  assert.equal(session.ag_features, 63)
  assert.ok(events.some((event) => event.type === 'ready'))
  assert.deepEqual(received.slice(0, 4), ['AT+BRSF=533', 'AT+CIND=?', 'AT+CIND?', 'AT+CMER=3,0,0,1'])
  await wait_for(() => received.length >= 4)

  await session.set_speaker_volume(5)
  assert.equal(session.speaker_volume, 5)
  await wait_for(() => received.includes('AT+VGS=5'))
  await right.send(enc.encode('\r\n+CIEV: 2,1\r\n'))
  await wait_for(() => session.indicators.call === 1)
  await session.set_codec(HFP_CODEC.MSBC)
  await wait_for(() => session.codec === HFP_CODEC.MSBC)
  await wait_for(() => received.includes('AT+BCS=2'))
  await session.hangup()
  await wait_for(() => received.includes('AT+CHUP'))
  await session.close()
  assert.equal(session.closed, true)
})

await test('HFP host finds the SDP record, opens RFCOMM and streams AT commands', async () => {
  const native = create_fake_native()
  const host = create_hfp_host({ native, now: () => 1000, wait: async () => {} })
  assert.equal(is_hfp_device({ uuids: [SDP_UUID.HFP] }), true)
  assert.equal(is_hfp_device({ uuids: [SDP_UUID.A2DP] }), false)
  const connection = await host.connect({ address: HEAD_ADDRESS, address_type: 0 })
  assert.ok(!(connection instanceof Error), connection?.message)
  assert.equal(connection.rfcomm_channel, 1)
  assert.equal(connection.role, 'audio_gateway')
  assert.equal(connection.record.service_name, 'Headset')
  assert.equal(connection.record.supported_features, 0x3f)
  assert.equal(connection.session.state, 'brsf')
  assert.deepEqual(host.connected(), [HEAD_ADDRESS])

  const opens = native.calls.filter((entry) => entry.name === 'sock_open')
  assert.deepEqual(opens.map((entry) => entry.proto), [DXBT.PROTO.L2CAP, DXBT.PROTO.RFCOMM])
  const connects = native.calls.filter((entry) => entry.name === 'l2cap_connect')
  assert.equal(connects[0].psm, 1)
  const rfcomm = native.calls.find((entry) => entry.name === 'rfcomm_connect')
  assert.deepEqual({ address: rfcomm.address, channel: rfcomm.channel }, { address: HEAD_ADDRESS, channel: 1 })
  const at = native.calls.find((entry) => entry.name === 'at')
  assert.equal(at.text, 'AT+BRSF=533\r')
  assert.equal(await host.disconnect(HEAD_ADDRESS), null)
  assert.deepEqual(host.connected(), [])
})

await test('HFP SCO audio maps CVSD to 8k sound endpoints and defers mSBC', async () => {
  const native = create_fake_native()
  const sound = fake_sound()
  const audio = await create_hfp_audio({ native, sound, address: HEAD_ADDRESS, codec: HFP_CODEC.CVSD })
  assert.ok(!(audio instanceof Error), audio?.message)
  assert.equal(audio.rate, 8000)
  assert.equal(audio.channels, 1)
  assert.deepEqual({
    direction: audio.playback.record.direction,
    mediaClass: audio.playback.record.mediaClass,
    rate: audio.playback.record.rate,
    channels: audio.playback.record.channels,
  }, { direction: 'playback', mediaClass: 'Audio/Sink', rate: 8000, channels: 1 })
  assert.deepEqual({
    direction: audio.capture.record.direction,
    mediaClass: audio.capture.record.mediaClass,
    rate: audio.capture.record.rate,
  }, { direction: 'capture', mediaClass: 'Audio/Source', rate: 8000 })
  assert.ok(audio.playback.record.nodeName.includes('bluez_sink.hfp'))
  assert.ok(audio.capture.record.nodeName.includes('bluez_source.hfp'))
  const sco = native.calls.find((entry) => entry.name === 'sock_open' && entry.proto === DXBT.PROTO.SCO)
  assert.ok(sco !== undefined)
  const connected = native.calls.find((entry) => entry.name === 'sco_connect')
  assert.equal(connected.address, HEAD_ADDRESS)
  assert.equal(await audio.close(), null)
  assert.equal(sound.events.filter((entry) => entry.kind === 'unregister').length, 2)
  assert.ok(native.calls.some((entry) => entry.name === 'close' && entry.fd === audio.fd))

  const deferred = create_msbc_codec()
  assert.equal(deferred.name, 'Deferred')
  assert.equal(deferred.code, DXBT.UNSUPPORTED)
  assert.equal(HFP_DEFERRED.msbc, true)
  const wideband = await create_hfp_audio({ native, sound, address: HEAD_ADDRESS, codec: HFP_CODEC.MSBC })
  assert.equal(wideband.name, 'Deferred')

  const no_sound = await create_hfp_audio({ native, sound: null, address: HEAD_ADDRESS })
  assert.equal(no_sound.name, 'NoSound')
  assert.equal(native.calls.at(-1).name, 'close')
})
