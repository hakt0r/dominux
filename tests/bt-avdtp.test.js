import { assert, test } from 'test:runner'
import {
  AVDTP_ERROR,
  AVDTP_MESSAGE_TYPE,
  AVDTP_PACKET_TYPE,
  AVDTP_SIGNAL,
  create_a2dp_acceptor,
  create_avdtp_client,
  create_rtp_packetizer,
  create_signal_reassembler,
  decode_capabilities,
  decode_rtp_packet,
  decode_seps,
  decode_signal_packet,
  DEFAULT_SBC_CAPABILITIES,
  DEFAULT_SBC_CONFIG,
  encode_capabilities,
  encode_rtp_header,
  encode_sbc_codec_capability,
  encode_seps,
  encode_signal,
  encode_signal_fragments,
  encode_signal_packet,
  find_capability,
  MEDIA_TYPE,
  negotiate_sbc,
  parse_rtp_header,
  seid_byte,
  seid_of,
  SEP_TYPE,
  SERVICE_CATEGORY,
  STREAM_STATE,
} from '../src/bt/profiles/a2dp/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'

const EMPTY = new Uint8Array(0)

const local_capabilities = () =>
  encode_capabilities([
    { category: SERVICE_CATEGORY.MEDIA_TRANSPORT, data: EMPTY },
    {
      category: SERVICE_CATEGORY.MEDIA_CODEC,
      data: encode_sbc_codec_capability(DEFAULT_SBC_CAPABILITIES),
    },
  ])

const make_system = ({ now = () => 1000, seps = null } = {}) => {
  const [client_channel, server_channel] = create_memory_channel_pair()
  const acceptor = create_a2dp_acceptor({
    seps,
    send: (packet) => server_channel.send(packet),
  })
  server_channel.on_data((frame) => {
    acceptor.receive(frame)
  })
  const client = create_avdtp_client({ channel: client_channel, now, timeout_ms: 100 })
  return { client, acceptor, client_channel, server_channel }
}

const default_seps = () => [
  { seid: 1, type: SEP_TYPE.SINK, media_type: MEDIA_TYPE.AUDIO, capabilities: local_capabilities() },
  { seid: 2, type: SEP_TYPE.SOURCE, media_type: MEDIA_TYPE.AUDIO, capabilities: local_capabilities() },
]

await test('AVDTP signaling codec fixtures encode headers, SEPs, capabilities and fragmentation', () => {
  const discover = encode_signal({ label: 5, message_type: AVDTP_MESSAGE_TYPE.COMMAND, signal: AVDTP_SIGNAL.DISCOVER })
  assert.deepEqual([...discover], [0x50, 0x01, 0x00, 0x00])
  const decoded = decode_signal_packet(discover)
  assert.equal(decoded.label, 5)
  assert.equal(decoded.packet_type, AVDTP_PACKET_TYPE.SINGLE)
  assert.equal(decoded.message_type, AVDTP_MESSAGE_TYPE.COMMAND)
  assert.equal(decoded.signal, AVDTP_SIGNAL.DISCOVER)
  assert.equal(decoded.length, 0)
  const reject = encode_signal({
    label: 2,
    message_type: AVDTP_MESSAGE_TYPE.REJECT,
    signal: AVDTP_SIGNAL.OPEN,
    payload: Uint8Array.of(AVDTP_ERROR.INVALID_STATE),
  })
  assert.equal(decode_signal_packet(reject).message_type, AVDTP_MESSAGE_TYPE.REJECT)
  assert.equal(decode_signal_packet(reject).payload[0], AVDTP_ERROR.INVALID_STATE)
  assert.ok(decode_signal_packet(Uint8Array.of(0x00, 0x01)) instanceof Error)
  assert.ok(
    decode_signal_packet(encode_signal_packet({
      signal: AVDTP_SIGNAL.DISCOVER,
      payload: Uint8Array.of(1, 2),
      length: 1,
    })) instanceof Error,
  )

  const seps = encode_seps([
    { seid: 1, in_use: true, media_type: MEDIA_TYPE.AUDIO, type: SEP_TYPE.SINK },
    { seid: 2, in_use: false, media_type: MEDIA_TYPE.AUDIO, type: SEP_TYPE.SOURCE },
  ])
  assert.deepEqual([...seps], [0x06, 0x04, 0x08, 0x00])
  assert.equal(seid_byte(1), 0x04)
  assert.equal(seid_of(0x06), 1)
  assert.deepEqual(decode_seps(seps), [
    { seid: 1, in_use: true, media_type: 0, type: 1 },
    { seid: 2, in_use: false, media_type: 0, type: 0 },
  ])
  assert.ok(decode_seps(Uint8Array.of(0x06)) instanceof Error)

  const capabilities = local_capabilities()
  const parsed = decode_capabilities(capabilities)
  assert.ok(!(parsed instanceof Error), parsed?.message)
  const codec = find_capability(parsed, SERVICE_CATEGORY.MEDIA_CODEC)
  assert.ok(codec !== null)
  assert.equal(codec.data.length, 6)
  assert.ok(decode_capabilities(Uint8Array.of(0x01, 0x05, 0x00)) instanceof Error)
  assert.ok(encode_capabilities([{ category: 1, data: new Uint8Array(256) }]) instanceof Error)

  const payload = Uint8Array.from({ length: 100 }, (_, index) => index)
  const fragments = encode_signal_fragments({
    label: 9,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.SET_CONFIGURATION,
    payload,
    max_bytes: 24,
  })
  assert.ok(fragments.length > 1)
  assert.equal(decode_signal_packet(fragments[0]).packet_type, AVDTP_PACKET_TYPE.START)
  assert.equal(decode_signal_packet(fragments[0]).length, 100)
  assert.equal(decode_signal_packet(fragments.at(-1)).packet_type, AVDTP_PACKET_TYPE.END)
  const reassemble = create_signal_reassembler()
  let complete = null
  for (const fragment of fragments) {
    const message = reassemble(fragment)
    if (message instanceof Error) assert.fail(message.message)
    if (message !== null) complete = message
  }
  assert.equal(complete.signal, AVDTP_SIGNAL.SET_CONFIGURATION)
  assert.deepEqual(complete.payload, payload)
  assert.ok(reassemble(encode_signal({ signal: AVDTP_SIGNAL.DISCOVER }).subarray(0, 2)) instanceof Error)
  const orphan = encode_signal_packet({
    signal: AVDTP_SIGNAL.SET_CONFIGURATION,
    packet_type: AVDTP_PACKET_TYPE.CONTINUE,
    payload: Uint8Array.of(1),
  })
  assert.ok(reassemble(orphan) instanceof Error)
})

await test('AVDTP state machine discovers SEPs, negotiates SBC and walks configure/open/start/suspend/close', async () => {
  const system = make_system({ seps: default_seps() })
  const seps = await system.client.discover()
  assert.ok(!(seps instanceof Error), seps?.message)
  assert.equal(seps.length, 2)
  assert.equal(seps[0].type, SEP_TYPE.SINK)
  assert.equal(seps[1].type, SEP_TYPE.SOURCE)
  assert.equal(seps[0].in_use, false)

  const capabilities = await system.client.get_capabilities(1)
  assert.ok(!(capabilities instanceof Error), capabilities?.message)
  const codec = find_capability(capabilities, SERVICE_CATEGORY.MEDIA_CODEC)
  assert.equal(codec.data.length, 6)
  const all = await system.client.get_all_capabilities(1)
  assert.ok(!(all instanceof Error), all?.message)

  const config = { ...DEFAULT_SBC_CONFIG, bitpool: 45 }
  const chosen = encode_capabilities([
    { category: SERVICE_CATEGORY.MEDIA_TRANSPORT, data: EMPTY },
    {
      category: SERVICE_CATEGORY.MEDIA_CODEC,
      data: encode_sbc_codec_capability({
        sampling_frequencies: [config.sampling_frequency],
        channel_modes: [config.channel_mode],
        blocks: [config.blocks],
        subbands: [config.subbands],
        allocation_methods: [config.allocation],
        bitpool_min: config.bitpool,
        bitpool_max: config.bitpool,
      }),
    },
  ])
  const configured = await system.client.set_configuration({
    acp_seid: 1,
    int_seid: 3,
    capabilities: chosen,
  })
  assert.equal(configured, null)
  assert.equal(system.client.state(1), STREAM_STATE.CONFIGURED)
  assert.equal(system.acceptor.sep(1).state, STREAM_STATE.CONFIGURED)
  assert.equal(system.acceptor.sep(1).initiator_seid, 3)
  assert.deepEqual(await system.client.get_configuration(1), decode_capabilities(chosen))

  assert.equal(await system.client.open(1), null)
  assert.equal(system.acceptor.sep(1).state, STREAM_STATE.OPEN)
  const reconfigured = await system.client.reconfigure({ seid: 1, capabilities: chosen })
  assert.equal(reconfigured, null)
  assert.equal(await system.client.start(1), null)
  assert.equal(system.acceptor.sep(1).state, STREAM_STATE.STREAMING)
  assert.equal(await system.client.suspend(1), null)
  assert.equal(system.acceptor.sep(1).state, STREAM_STATE.OPEN)
  assert.equal(await system.client.start(1), null)
  assert.equal(await system.client.close_stream(1), null)
  assert.equal(system.acceptor.sep(1).state, STREAM_STATE.IDLE)
  assert.equal(system.client.state(1), STREAM_STATE.IDLE)
})

await test('AVDTP rejects invalid transitions, unknown SEIDs, in-use SEPs and malformed commands', async () => {
  const system = make_system({ seps: default_seps() })
  const bad_start = system.acceptor.receive(encode_signal({
    label: 1,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.START,
    payload: Uint8Array.of(seid_byte(1)),
  }))
  assert.equal(bad_start.length, 1)
  const start_response = decode_signal_packet(bad_start[0])
  assert.equal(start_response.message_type, AVDTP_MESSAGE_TYPE.REJECT)
  assert.equal(start_response.payload[0], AVDTP_ERROR.INVALID_STATE)

  const unknown = await system.client.get_capabilities(55)
  assert.ok(unknown instanceof Error)
  assert.equal(unknown.code, AVDTP_ERROR.BAD_ACP_SEID)

  const unknown_raw = system.acceptor.receive(encode_signal({
    label: 2,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.OPEN,
    payload: Uint8Array.of(seid_byte(55)),
  }))
  assert.equal(decode_signal_packet(unknown_raw[0]).payload[0], AVDTP_ERROR.BAD_ACP_SEID)

  const bad_length = system.acceptor.receive(encode_signal({
    label: 3,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.DISCOVER,
    payload: Uint8Array.of(1),
  }))
  assert.equal(decode_signal_packet(bad_length[0]).payload[0], AVDTP_ERROR.BAD_LENGTH)

  const unsupported = system.acceptor.receive(encode_signal({
    label: 4,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.SECURITY_CONTROL,
    payload: Uint8Array.of(seid_byte(1)),
  }))
  assert.equal(decode_signal_packet(unsupported[0]).payload[0], AVDTP_ERROR.NOT_SUPPORTED_COMMAND)

  const caps = local_capabilities()
  const configured = await system.client.set_configuration({ acp_seid: 1, int_seid: 4, capabilities: caps })
  assert.equal(configured, null)
  const in_use = system.acceptor.receive(encode_signal({
    label: 5,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.SET_CONFIGURATION,
    payload: Uint8Array.from([seid_byte(1), seid_byte(5), ...caps]),
  }))
  assert.equal(decode_signal_packet(in_use[0]).payload[0], AVDTP_ERROR.SEP_IN_USE)

  const client_bad = await system.client.start(1)
  assert.ok(client_bad instanceof Error)
  assert.equal(client_bad.code, AVDTP_ERROR.INVALID_STATE)

  const missing_codec = system.acceptor.receive(encode_signal({
    label: 6,
    message_type: AVDTP_MESSAGE_TYPE.COMMAND,
    signal: AVDTP_SIGNAL.SET_CONFIGURATION,
    payload: Uint8Array.from([seid_byte(2), seid_byte(6), 0x02, 0x00]),
  }))
  assert.equal(decode_signal_packet(missing_codec[0]).payload[0], AVDTP_ERROR.BAD_CODEC_FORMAT)

  const malformed = system.acceptor.receive(Uint8Array.of(0x00, 0x01, 0x00, 0xff))
  assert.deepEqual(malformed, [])
})

await test('AVDTP client correlations time out when the peer stays silent', async () => {
  const [client_channel, server_channel] = create_memory_channel_pair()
  const sent = []
  server_channel.on_data((frame) => sent.push(frame))
  let clock = 5000
  const client = create_avdtp_client({
    channel: client_channel,
    now: () => clock,
    timeout_ms: 250,
  })
  const pending = client.discover()
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(sent.length, 1)
  assert.equal(client.pending(), 1)
  const not_yet = await client.tick(5100)
  assert.equal(not_yet, 0)
  clock = 5300
  const expired = await client.tick(clock)
  assert.equal(expired, 1)
  const result = await pending
  assert.ok(result instanceof Error)
  assert.equal(result.code, AVDTP_ERROR.TIMEOUT)
  assert.equal(result.signal, AVDTP_SIGNAL.DISCOVER)
})

await test('RTP/SBC framing carries SBC frames with sequence, timestamp and marker fields', () => {
  const config = { ...DEFAULT_SBC_CONFIG }
  const samples = config.blocks * config.subbands
  const pcm = new Uint8Array(samples * 4)
  const view = new DataView(pcm.buffer)
  for (let sample = 0; sample < samples; sample += 1) {
    const value = Math.round(9000 * Math.sin((2 * Math.PI * 440 * sample) / config.sampling_frequency))
    view.setInt16(sample * 4, value, true)
    view.setInt16(sample * 4 + 2, -value, true)
  }
  const rtp = create_rtp_packetizer({ config, ssrc: 0x11223344, sequence: 0x1233, timestamp: 0xfff0 })
  const packets = rtp.packetize(pcm)
  assert.ok(!(packets instanceof Error), packets?.message)
  assert.equal(packets.length, 1)
  const header = parse_rtp_header(packets[0])
  assert.ok(!(header instanceof Error), header?.message)
  assert.equal(header.version, 2)
  assert.equal(header.marker, true)
  assert.equal(header.payload_type, 96)
  assert.equal(header.sequence, 0x1233)
  assert.equal(header.timestamp, 0xfff0)
  assert.equal(header.ssrc, 0x11223344)
  const parsed = decode_rtp_packet(packets[0])
  assert.equal(parsed.payload.length, 119)
  assert.equal(parsed.payload[0], 0x9c)
  const decoded = rtp.depacketize(packets[0])
  assert.ok(!(decoded instanceof Error), decoded?.message)
  assert.equal(decoded.pcm.length, pcm.length)
  assert.equal(decoded.header.sequence, 0x1233)

  const second_pcm = pcm.slice()
  const second = rtp.packetize(second_pcm)
  assert.equal(second.length, 1)
  const second_header = parse_rtp_header(second[0])
  assert.equal(second_header.sequence, 0x1234)
  assert.equal(second_header.timestamp, (0xfff0 + samples) >>> 0)
  assert.equal(second_header.marker, false)

  assert.deepEqual([...encode_rtp_header({
    marker: true,
    payload_type: 96,
    sequence: 0x1234,
    timestamp: 0x11223344,
    ssrc: 0x55667788,
  })], [0x80, 0xe0, 0x12, 0x34, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88])
  assert.ok(parse_rtp_header(Uint8Array.of(0x40, 0x00, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)) instanceof Error)

  const negotiated = negotiate_sbc(DEFAULT_SBC_CAPABILITIES, DEFAULT_SBC_CAPABILITIES, { max_frame_bytes: 100 })
  assert.ok(!(negotiated instanceof Error), negotiated?.message)
  assert.ok(negotiated.bitpool < DEFAULT_SBC_CONFIG.bitpool)
})
