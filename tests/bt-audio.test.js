import { assert, test } from 'test:runner'
import { DXBT } from '../src/backend/bt.js'
import {
  create_a2dp_acceptor,
  create_a2dp_host,
  create_media_thread,
  create_pcm_ring,
  create_rtp_packetizer,
  create_sound_bridge,
  create_sound_endpoint,
  decode_rtp_packet,
  DEFAULT_SBC_CONFIG,
  milli_to_volume,
  parse_rtp_header,
  release_sound_endpoint,
  set_sound_endpoint_volume,
  volume_to_milli,
} from '../src/bt/profiles/a2dp/index.js'
import { create_memory_channel_pair } from '../src/bt/profiles/l2cap.js'
import { is_hid_device } from '../src/bt/profiles/hid/index.js'
import { SDP_UUID } from '../src/bt/profiles/sdp/constants.js'

const ADDRESS = '11:22:33:44:55:66'

const pcm_frame = (config, freq = 440) => {
  const channels = config.channel_mode === 'mono' ? 1 : 2
  const samples = config.blocks * config.subbands
  const out = new Uint8Array(samples * channels * 2)
  const view = new DataView(out.buffer)
  for (let sample = 0; sample < samples; sample += 1) {
    const value = Math.round(10000 * Math.sin((2 * Math.PI * freq * sample) / config.sampling_frequency))
    for (let channel = 0; channel < channels; channel += 1) {
      view.setInt16((sample * channels + channel) * 2, channel === 1 ? -value : value, true)
    }
  }
  return out
}

const fake_sound = () => {
  const records = []
  const events = []
  return {
    records,
    events,
    async register_endpoint(record) {
      records.push(record)
      events.push({ kind: 'register', record })
      return { endpoint: record.nodeName }
    },
    async unregister_endpoint(record) {
      events.push({ kind: 'unregister', record })
      return null
    },
    async set_volume(record, milli, volume) {
      events.push({ kind: 'volume', milli, volume, record })
      return null
    },
  }
}

await test('sound endpoint contract maps A2DP source/sink to playback/capture nodes and degrades without a server', async () => {
  const sound = fake_sound()
  const source = await create_sound_endpoint({
    sound,
    role: 'source',
    rate: 44100,
    channels: 2,
    ringFd: 21,
    ringBytes: 4096,
    device: ADDRESS,
    properties: { 'bluetooth.codec': 'SBC' },
  })
  assert.ok(!(source instanceof Error), source?.message)
  assert.deepEqual({
    direction: source.record.direction,
    mediaClass: source.record.mediaClass,
    format: source.record.format,
    rate: source.record.rate,
    channels: source.record.channels,
    ringFd: source.record.ringFd,
    ringBytes: source.record.ringBytes,
  }, {
    direction: 'playback',
    mediaClass: 'Audio/Sink',
    format: 'S16LE',
    rate: 44100,
    channels: 2,
    ringFd: 21,
    ringBytes: 4096,
  })
  assert.match(source.record.nodeName, /bluez_sink/)
  assert.equal(source.record.properties['bluetooth.codec'], 'SBC')
  assert.equal(sound.records.length, 1)

  const sink = await create_sound_endpoint({
    sound,
    role: 'sink',
    rate: 48000,
    channels: 2,
    ringFd: 22,
    ringBytes: 2048,
    device: ADDRESS,
  })
  assert.ok(!(sink instanceof Error), sink?.message)
  assert.equal(sink.record.direction, 'capture')
  assert.equal(sink.record.mediaClass, 'Audio/Source')
  assert.match(sink.record.nodeName, /bluez_source/)

  const missing = await create_sound_endpoint({ sound: null, role: 'source' })
  assert.ok(missing instanceof Error)
  assert.equal(missing.code, DXBT.UNSUPPORTED)
  assert.equal(missing.name, 'NoSound')
  assert.equal(create_sound_bridge({ sound: null }).available(), false)
  assert.equal((await create_sound_endpoint({ sound: null, role: 'sink' })).code, DXBT.UNSUPPORTED)

  const ring = create_pcm_ring({ bytes: 16, fd: 5 })
  assert.equal(ring.write(new Uint8Array(20)).accepted, 16)
  assert.equal(ring.write(new Uint8Array(20)).overflow, true)
  assert.equal(ring.readable(), 16)
  assert.equal(ring.read(8).length, 8)
  assert.equal(ring.read(100).length, 8)
  assert.equal(ring.readable(), 0)
  assert.equal(await release_sound_endpoint(source), null)
  assert.equal(source.active, false)
})

await test('playback media thread reads PCM ring, encodes RTP/SBC and updates snapshot/version/wake without callbacks', async () => {
  const sound = fake_sound()
  const endpoint = await create_sound_endpoint({
    sound,
    role: 'source',
    rate: 44100,
    channels: 2,
    ringFd: 31,
    ringBytes: 4096,
    device: ADDRESS,
  })
  assert.ok(!(endpoint instanceof Error), endpoint?.message)
  const config = { ...DEFAULT_SBC_CONFIG }
  const rtp = create_rtp_packetizer({ config, ssrc: 0x10203040 })
  assert.ok(!(rtp instanceof Error), rtp?.message)
  const spy = { calls: 0 }
  const thread = create_media_thread({
    role: 'source',
    endpoint,
    config,
    rtp,
    id: endpoint.id,
    on_frame: () => {
      spy.calls += 1
    },
  })
  assert.ok(!(thread instanceof Error), thread?.message)
  assert.equal(typeof thread.wake_fd, 'number')
  thread.start()
  assert.equal(thread.take_wake(), true)
  assert.equal(thread.take_wake(), false)
  const started_version = thread.version()
  const before = thread.snapshot()
  assert.equal(before.state, 'active')
  assert.equal(before.wake_fd, thread.wake_fd)

  const pcm = pcm_frame(config)
  const written = endpoint.ring.write(pcm)
  assert.equal(written.accepted, pcm.length)
  const pumped = await thread.pump()
  assert.equal(pumped, 1)
  const outbox = thread.drain_outbox()
  assert.equal(outbox.length, 1)
  const header = parse_rtp_header(outbox[0])
  assert.ok(!(header instanceof Error), header?.message)
  assert.equal(header.version, 2)
  assert.equal(header.payload_type, 96)
  assert.equal(header.marker, true)
  assert.equal(header.ssrc, 0x10203040)
  const parsed = decode_rtp_packet(outbox[0])
  assert.equal(parsed.payload[0], 0x9c)
  const decoded = rtp.depacketize(outbox[0])
  assert.ok(!(decoded instanceof Error), decoded?.message)
  assert.equal(decoded.pcm.length, pcm.length)
  const after = thread.snapshot()
  assert.ok(after.version > started_version)
  assert.equal(after.packets, 1)
  assert.equal(after.frames, 1)
  assert.equal(after.pcm_bytes, pcm.length)
  assert.equal(after.timestamp, 0)
  assert.equal(after.wake_pending, true)
  assert.equal(thread.take_wake(), true)
  assert.equal(thread.take_wake(), false)
  assert.deepEqual(JSON.parse(thread.snapshot_json()).packets, 1)
  assert.equal(spy.calls, 0)
  assert.equal(await thread.pump(), 0)

  const volume_version = thread.version()
  assert.equal(await thread.set_volume(100), null)
  const volume_snapshot = thread.snapshot()
  assert.equal(volume_snapshot.volume, 100)
  assert.equal(volume_snapshot.milli, volume_to_milli(100))
  assert.ok(volume_snapshot.version > volume_version)
  assert.deepEqual(sound.events.at(-1).milli, volume_to_milli(100))
  assert.deepEqual(sound.events.at(-1).volume, 100)
  assert.equal(volume_to_milli(0), 0)
  assert.equal(volume_to_milli(127), 1000)
  assert.equal(volume_to_milli(64), 504)
  assert.equal(milli_to_volume(0), 0)
  assert.equal(milli_to_volume(1000), 127)
  assert.equal(milli_to_volume(504), 64)

  thread.suspend()
  endpoint.ring.write(pcm)
  assert.equal(await thread.pump(), 0)
  thread.resume()
  assert.equal(await thread.pump(), 1)
  thread.stop()
  await thread.close()
})

await test('capture media thread decodes RTP/SBC into the PCM ring and counts ring overflow', async () => {
  const sound = fake_sound()
  const config = { ...DEFAULT_SBC_CONFIG }
  const pcm = pcm_frame(config)
  const rtp = create_rtp_packetizer({ config, ssrc: 7 })
  const packets = rtp.packetize(pcm)
  assert.equal(packets.length, 1)

  const endpoint = await create_sound_endpoint({
    sound,
    role: 'sink',
    rate: 44100,
    channels: 2,
    ringFd: 41,
    ringBytes: 4096,
    device: ADDRESS,
  })
  assert.ok(!(endpoint instanceof Error), endpoint?.message)
  const thread = create_media_thread({ role: 'sink', endpoint, config, rtp, id: endpoint.id })
  assert.ok(!(thread instanceof Error), thread?.message)
  thread.start()
  const decoded = thread.push_packet(packets[0])
  assert.ok(!(decoded instanceof Error), decoded?.message)
  const snapshot = thread.snapshot()
  assert.equal(snapshot.packets, 1)
  assert.equal(snapshot.frames, 1)
  assert.equal(snapshot.xruns, 0)
  assert.equal(endpoint.ring.readable(), pcm.length)
  const captured = endpoint.ring.read(pcm.length)
  assert.equal(captured.length, pcm.length)
  assert.ok(captured.some((byte) => byte !== 0))
  assert.ok(thread.take_wake() === true)
  assert.equal(thread.push_packet(Uint8Array.of(1, 2, 3)) instanceof Error, true)

  const small = await create_sound_endpoint({
    sound,
    role: 'sink',
    rate: 44100,
    channels: 2,
    ringFd: 42,
    ringBytes: 64,
    device: ADDRESS,
  })
  const small_thread = create_media_thread({ role: 'sink', endpoint: small, config, rtp, id: small.id })
  small_thread.start()
  const overflow = small_thread.push_packet(packets[0])
  assert.ok(!(overflow instanceof Error), overflow?.message)
  assert.equal(small_thread.snapshot().xruns, 1)
  assert.equal(small_thread.snapshot().dropped, pcm.length - 64)
  await thread.close()
  await small_thread.close()
})

const connect_fixture = async (
  { role = 'source', sound = fake_sound(), sbc_backend = 'own', sbc_load = undefined } = {},
) => {
  const [client_channel, server_channel] = create_memory_channel_pair()
  const acceptor = create_a2dp_acceptor({ send: (packet) => server_channel.send(packet) })
  server_channel.on_data((frame) => acceptor.receive(frame))
  const [client_stream, peer_stream] = create_memory_channel_pair()
  const received = []
  peer_stream.on_data((bytes) => received.push(bytes))
  const host = create_a2dp_host({
    sound,
    sbc_backend,
    sbc_load,
    now: () => 1000,
    timeout_ms: 100,
    wait: async () => {},
    channel_factory: ({ purpose }) => (purpose === 'stream' ? client_stream : client_channel),
  })
  const connection = await host.connect({ address: ADDRESS, role, ringBytes: 4096 })
  return { host, connection, acceptor, peer_stream, received, sound }
}

await test('A2DP host fixture connects Source/Sink through AVDTP, sound endpoint and RTP media', async () => {
  const source = await connect_fixture({ role: 'source' })
  assert.ok(!(source.connection instanceof Error), source.connection?.message)
  assert.equal(source.connection.role, 'source')
  assert.equal(source.connection.seid, 1)
  assert.equal(source.acceptor.sep(1).state, 'streaming')
  assert.equal(source.connection.endpoint.record.direction, 'playback')
  assert.equal(source.connection.endpoint.record.mediaClass, 'Audio/Sink')
  assert.equal(source.sound.records.length, 1)
  assert.equal(source.host.connection(ADDRESS), source.connection)
  const pcm = pcm_frame(DEFAULT_SBC_CONFIG)
  source.connection.endpoint.ring.write(pcm)
  assert.equal(await source.connection.media.pump(), 1)
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(source.received.length, 1)
  const packet = source.received[0]
  const header = parse_rtp_header(packet)
  assert.equal(header.payload_type, 96)
  assert.equal(source.connection.media.snapshot().packets, 1)

  assert.equal(await source.connection.set_volume(90), null)
  assert.equal(source.connection.media.snapshot().volume, 90)
  assert.equal(await source.connection.suspend(), null)
  assert.equal(source.connection.state, 'open')
  assert.equal(source.acceptor.sep(1).state, 'open')
  assert.equal(await source.connection.resume(), null)
  assert.equal(source.connection.state, 'streaming')
  assert.equal(await source.host.disconnect(ADDRESS), null)
  assert.equal(source.host.connection(ADDRESS), null)
  assert.equal(source.acceptor.sep(1).state, 'idle')
  assert.equal(source.connection.endpoint.active, false)
  assert.equal(source.sound.events.at(-1).kind, 'unregister')

  const sink = await connect_fixture({ role: 'sink' })
  assert.ok(!(sink.connection instanceof Error), sink.connection?.message)
  assert.equal(sink.connection.role, 'sink')
  assert.equal(sink.connection.seid, 2)
  assert.equal(sink.acceptor.sep(2).state, 'streaming')
  assert.equal(sink.connection.endpoint.record.direction, 'capture')
  assert.equal(sink.connection.endpoint.record.mediaClass, 'Audio/Source')
  const rtp = create_rtp_packetizer({ config: { ...DEFAULT_SBC_CONFIG }, ssrc: 3 })
  const packets = rtp.packetize(pcm)
  await sink.peer_stream.send(packets[0])
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(sink.connection.endpoint.ring.readable(), pcm.length)
  const captured = sink.connection.endpoint.ring.read(pcm.length)
  assert.equal(captured.length, pcm.length)
  assert.equal(sink.connection.media.snapshot().packets, 1)
  await sink.host.disconnect(ADDRESS)
  assert.equal(sink.acceptor.sep(2).state, 'idle')
})

await test('A2DP degrades cleanly when the sound server or SBC library is missing while HID stays available', async () => {
  const host = create_a2dp_host({
    sound: null,
    channel_factory: async () => {
      throw new Error('must not open a channel without a sound server')
    },
  })
  const no_sound = await host.connect({ address: ADDRESS, role: 'source' })
  assert.ok(no_sound instanceof Error)
  assert.equal(no_sound.code, DXBT.UNSUPPORTED)
  assert.equal(no_sound.name, 'NoSound')

  const sound = fake_sound()
  const lib_host = create_a2dp_host({
    sound,
    sbc_backend: 'libsbc',
    sbc_load: async () => new Error('missing libsbc'),
    channel_factory: async () => {
      throw new Error('must not open a channel without SBC')
    },
  })
  const no_lib = await lib_host.connect({ address: ADDRESS, role: 'source' })
  assert.ok(no_lib instanceof Error)
  assert.equal(no_lib.code, DXBT.NO_LIB)
  assert.equal(sound.records.length, 0)
  assert.equal(is_hid_device({ uuids: [SDP_UUID.HID] }), true)
  const auto_host = create_a2dp_host({
    sound: fake_sound(),
    sbc_backend: 'auto',
    sbc_load: async () => new Error('missing libsbc'),
    native: null,
  })
  const auto_result = await auto_host.connect({ address: ADDRESS, role: 'source' })
  assert.ok(auto_result instanceof Error)
  assert.match(auto_result.message, /native backend is unavailable/)
  await set_sound_endpoint_volume(
    await create_sound_endpoint({
      sound,
      role: 'source',
      rate: 44100,
      channels: 2,
      ringFd: 50,
      ringBytes: 512,
    }),
    32,
  )
  assert.equal(sound.events.at(-1).milli, volume_to_milli(32))
})
