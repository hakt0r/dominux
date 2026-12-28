// audio service — bounded loop, slow readers, control surface and worker boot.
import { assert, test } from 'test:runner'
import { create_fake_engine } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import { run_audio } from '../src/subsystems/audio/index.js'
import { normalize_state as tray_normalize } from '../src/tray/audio/state.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  COMMAND_CREATE_PLAYBACK_STREAM,
  COMMAND_GET_SERVER_INFO,
  COMMAND_GET_SINK_INFO_LIST,
  COMMAND_REPLY,
  INVALID_INDEX,
  SAMPLE_S16LE,
  VOLUME_NORM,
} from '../src/audio/pulse/constants.js'
import { encode_auth_request, encode_client_name } from '../src/audio/pulse/auth.js'
import { create_reader as stream_reader, encode_frame, packet_frame } from '../src/audio/pulse/pstream.js'
import { create_reader as tag_reader, create_writer } from '../src/audio/pulse/tagstruct.js'
import {
  authenticate,
  build_playback,
  call,
  control,
  COOKIE,
  make_peer,
  MAX_U32,
  NORM_VOLUME,
  open_packet,
  setup,
  sleep,
  SPEC,
  STEREO,
  str,
  take,
  the_error,
  u32,
  UID,
} from './audio-service-helpers.js'
test('tick bounds accepts and per-client reads', async () => {
  const { service, transport } = await setup({
    service: { limits: { accept_per_tick: 1, reads_per_client: 1 } },
  })
  const first = make_peer(transport)
  make_peer(transport)
  await service.tick()
  assert.equal(service.connections.length, 1)
  await service.tick()
  assert.equal(service.connections.length, 2)
  await authenticate(service, first)
  const writer_a = create_writer()
  writer_a.u32(COMMAND_GET_SERVER_INFO)
  writer_a.u32(10)
  const writer_b = create_writer()
  writer_b.u32(COMMAND_GET_SERVER_INFO)
  writer_b.u32(11)
  transport.client_write(first.conn, encode_frame(packet_frame(writer_a.bytes())))
  transport.client_write(first.conn, encode_frame(packet_frame(writer_b.bytes())))
  await service.tick()
  const first_tick = first.receive().filter((frame) => frame.kind === 'packet').map(open_packet)
  assert.deepEqual(first_tick.map((entry) => entry.tag), [10])
  await service.tick()
  const second_tick = first.receive().filter((frame) => frame.kind === 'packet').map(open_packet)
  assert.deepEqual(second_tick.map((entry) => entry.tag), [11])
  await service.stop()
})
test('slow readers overflow and close while fast clients keep working', async () => {
  const { service, transport } = await setup({
    service: { limits: { max_outbox: 512 } },
  })
  const fast = make_peer(transport)
  await authenticate(service, fast, 'fast')
  const slow = make_peer(transport)
  await authenticate(service, slow, 'slow')
  transport.set_write_limit(slow.conn, 5)
  const request = encode_frame(packet_frame((() => {
    const writer = create_writer()
    writer.u32(COMMAND_GET_SINK_INFO_LIST)
    writer.u32(20)
    return writer.bytes()
  })()))
  for (let index = 0; index < 8; index += 1) transport.client_write(slow.conn, request)
  await service.tick()
  assert.equal(service.connections.length, 1)
  assert.equal(service.connections[0].client_index, 0)
  const reply = open_packet(
    (await call(service, fast, COMMAND_GET_SERVER_INFO, 30)).find((frame) =>
      frame.kind === 'packet' && open_packet(frame).tag === 30
    ),
  )
  assert.equal(str(reply.reader), 'dominux')
  assert.equal(slow.receive().some((frame) => frame.kind === 'packet'), false)
  await service.stop()
})
test('snapshot matches the tray audio model and includes stream nodes', async () => {
  const { service, transport } = await setup({
    engine_options: { levels: { sink: [0.25, 0.5], source: [0.75, 1] } },
  })
  const peer = make_peer(transport)
  await authenticate(service, peer, 'Music')
  await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 40, (writer) => build_playback(writer, 'Song'))
  const raw = await service.snapshot()
  assert.equal(raw.sink, 'alsa_output.dummy.analog-stereo')
  assert.equal(raw.source, 'alsa_input.dummy.analog-stereo')
  assert.deepEqual(raw.levels, { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(raw.devices.length, 1)
  assert.equal(raw.nodes.length, 3)
  assert.deepEqual(raw.nodes.map((node) => node.class), ['Audio/Sink', 'Audio/Source', 'Stream/Output/Audio'])
  const playable = raw.nodes[2]
  assert.equal(playable.app, 'Music')
  assert.equal(playable.media, 'Song')
  assert.equal(playable.id, 2000)
  const normalized = tray_normalize(raw)
  assert.equal(normalized.sink, raw.sink)
  assert.equal(normalized.source, raw.source)
  assert.equal(normalized.devices[0].form_factor, 'speaker')
  assert.equal(normalized.devices[0].profile, 1)
  assert.equal(normalized.nodes[0].kind, 'sink')
  assert.equal(normalized.nodes[1].kind, 'source')
  assert.equal(normalized.nodes[2].kind, 'stream-sink')
  assert.equal(normalized.nodes[2].percent, 100)
  assert.deepEqual(normalized.levels.sink, [0.25, 0.5])
  await service.stop()
})
test('JSON-lines control surface reads and mutates state with cubic volumes', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer, 'Music')
  await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 50, (writer) => build_playback(writer, 'Song'))

  const snapshot = await control(service, { op: 'snapshot' })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.state.nodes.length, 3)
  const levels = await control(service, { op: 'levels' })
  assert.deepEqual(levels.levels, { sink: [0, 0], source: [0, 0] })
  const devices = await control(service, { op: 'devices' })
  assert.equal(devices.devices.length, 1)

  const volume = await control(service, {
    op: 'set_volume',
    kind: 'sink',
    name: 'alsa_output.dummy.analog-stereo',
    percent: 50,
  })
  assert.equal(volume.ok, true)
  assert.deepEqual(engine.sinks()[0].volume, [0.125, 0.125])
  assert.equal(volume.state.nodes[0].volume, 0.125)
  assert.equal(tray_normalize(volume.state).nodes[0].percent, 50)
  const muted = await control(service, {
    op: 'set_mute',
    kind: 'sink',
    name: 'alsa_output.dummy.analog-stereo',
    mute: true,
  })
  assert.equal(muted.ok, true)
  assert.equal(engine.sinks()[0].mute, true)
  assert.equal(muted.state.nodes[0].mute, true)

  const stream_volume = await control(service, { op: 'set_volume', kind: 'stream', index: 0, percent: 50 })
  assert.equal(stream_volume.ok, true)
  assert.deepEqual(engine.streams()[0].volume, [0.125, 0.125])
  const stream_node = stream_volume.state.nodes.find((node) => node.class === 'Stream/Output/Audio')
  assert.equal(stream_node.volume, 0.125)
  assert.equal(tray_normalize(stream_volume.state).nodes.find((node) => node.stream).percent, 50)
  const stream_mute = await control(service, { op: 'set_mute', kind: 'stream', index: 0, mute: true })
  assert.equal(stream_mute.ok, true)
  assert.equal(engine.streams()[0].mute, true)

  const default_set = await control(service, {
    op: 'set_default',
    name: 'alsa_input.dummy.analog-stereo',
    source: true,
  })
  assert.equal(default_set.ok, true)
  assert.equal(default_set.state.source, 'alsa_input.dummy.analog-stereo')
  const profile = await control(service, { op: 'set_profile', id: 10, profile: 0 })
  assert.equal(profile.ok, true)
  assert.equal(engine.devices()[0].profile, 0)
  const bad_profile = await control(service, { op: 'set_profile', id: 99, profile: 0 })
  assert.equal(bad_profile.ok, false)
  const bad_op = await control(service, { op: 'bogus' })
  assert.equal(bad_op.ok, false)
  const bad_json = JSON.parse(await service.control_line('{nope'))
  assert.equal(bad_json.ok, false)
  assert.ok(bad_json.error.includes('invalid control JSON'))
  await service.stop()
})
