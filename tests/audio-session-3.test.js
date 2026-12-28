import { assert, test } from 'test:runner'
import { create_fake_engine } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import { VERSION } from '../src/version.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  COMMAND_ERROR,
  COMMAND_GET_CARD_INFO,
  COMMAND_GET_CARD_INFO_LIST,
  COMMAND_GET_CLIENT_INFO,
  COMMAND_GET_CLIENT_INFO_LIST,
  COMMAND_GET_MODULE_INFO,
  COMMAND_GET_MODULE_INFO_LIST,
  COMMAND_GET_SERVER_INFO,
  COMMAND_GET_SINK_INFO,
  COMMAND_GET_SINK_INFO_LIST,
  COMMAND_GET_SOURCE_INFO,
  COMMAND_GET_SOURCE_INFO_LIST,
  COMMAND_LOAD_MODULE,
  COMMAND_LOOKUP_SINK,
  COMMAND_LOOKUP_SOURCE,
  COMMAND_REGISTER_MEMFD_SHMID,
  COMMAND_REPLY,
  COMMAND_SET_CLIENT_NAME,
  COMMAND_SET_DEFAULT_SINK,
  COMMAND_SET_DEFAULT_SOURCE,
  COMMAND_SET_SINK_MUTE,
  COMMAND_SET_SINK_VOLUME,
  COMMAND_SET_SOURCE_MUTE,
  COMMAND_SET_SOURCE_VOLUME,
  COMMAND_STAT,
  COMMAND_SUBSCRIBE,
  COMMAND_SUBSCRIBE_EVENT,
  ENCODING_PCM,
  ERROR_INVALID,
  ERROR_NOENTITY,
  ERROR_NOTSUPPORTED,
  ERROR_VERSION,
  INVALID_INDEX,
  SAMPLE_S16LE,
  SUBSCRIPTION_EVENT_CHANGE,
  SUBSCRIPTION_EVENT_CLIENT,
  SUBSCRIPTION_EVENT_REMOVE,
  SUBSCRIPTION_EVENT_SERVER,
  SUBSCRIPTION_EVENT_SINK,
  SUBSCRIPTION_MASK_CLIENT,
  SUBSCRIPTION_MASK_SERVER,
  SUBSCRIPTION_MASK_SINK,
  SUBSCRIPTION_MASK_SINK_INPUT,
  SUBSCRIPTION_MASK_SOURCE,
  SUBSCRIPTION_MASK_SOURCE_OUTPUT,
  VOLUME_NORM,
} from '../src/audio/pulse/constants.js'
import { encode_auth_request, encode_client_name } from '../src/audio/pulse/auth.js'
import { create_reader as stream_reader, encode_frame, packet_frame } from '../src/audio/pulse/pstream.js'
import { create_reader as tag_reader, create_writer } from '../src/audio/pulse/tagstruct.js'
import { plist_get_string } from '../src/audio/pulse/proplist.js'
import { subscription_snapshot } from '../src/audio/service/events.js'
import {
  authenticate,
  bool,
  call,
  channel_map,
  COOKIE,
  cvolume,
  decode_client,
  decode_endpoint,
  expect_error,
  format_info,
  make_peer,
  open_packet,
  proplist,
  reply_of,
  sample_spec,
  SERVER_COOKIE,
  set_client_name,
  setup,
  str,
  subscribe_events,
  u32,
  u8,
  UID,
  usec,
  volume_value,
} from './audio-session-helpers.js'
test('subscription masks fan out filtered new/change/remove events', async () => {
  const { service, transport } = await setup()
  const subscriber = make_peer(transport)
  await authenticate(service, subscriber, { name: 'watcher' })
  const all_mask = SUBSCRIPTION_MASK_SINK | SUBSCRIPTION_MASK_SOURCE |
    SUBSCRIPTION_MASK_CLIENT | SUBSCRIPTION_MASK_SINK_INPUT | SUBSCRIPTION_MASK_SOURCE_OUTPUT |
    SUBSCRIPTION_MASK_SERVER
  await call(service, subscriber, COMMAND_SUBSCRIBE, 60, (writer) => writer.u32(all_mask))
  subscriber.receive()
  assert.equal(subscription_snapshot(service.state)['0'], all_mask)

  const sink_only = make_peer(transport)
  await authenticate(service, sink_only, { name: 'sinks-watcher' })
  await call(service, sink_only, COMMAND_SUBSCRIBE, 61, (writer) => writer.u32(SUBSCRIPTION_MASK_SINK))
  sink_only.receive()
  await service.tick()
  const new_client_events = subscribe_events(subscriber.receive())
  assert.ok(new_client_events.some((entry) => entry.event === (SUBSCRIPTION_EVENT_CLIENT | 0x00) && entry.index === 1))
  assert.ok(subscribe_events(sink_only.receive()).every((entry) => (entry.event & 0xf) === SUBSCRIPTION_EVENT_SINK))

  const actor = make_peer(transport)
  await authenticate(service, actor, { name: 'actor' })
  await service.tick()
  subscriber.receive()
  sink_only.receive()
  await call(service, actor, COMMAND_SET_SINK_VOLUME, 62, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.cvolume({ channels: 1, values: [0x8000] })
  })
  const sink_events = subscribe_events(subscriber.receive())
  assert.deepEqual(sink_events, [{
    tag: INVALID_INDEX,
    event: SUBSCRIPTION_EVENT_SINK | SUBSCRIPTION_EVENT_CHANGE,
    index: 0,
  }])
  const sink_only_events = subscribe_events(sink_only.receive())
  assert.deepEqual(sink_only_events, sink_events)
  await call(service, actor, COMMAND_SET_DEFAULT_SINK, 63, (writer) => {
    writer.string('alsa_output.dummy.analog-stereo')
  })
  const server_events = subscribe_events(subscriber.receive())
  assert.ok(
    server_events.some((entry) =>
      entry.event === (SUBSCRIPTION_EVENT_SERVER | SUBSCRIPTION_EVENT_CHANGE) && entry.index === 0
    ),
  )
  assert.deepEqual(subscribe_events(sink_only.receive()), [])
  await call(service, actor, COMMAND_SET_CLIENT_NAME, 64, (writer) => {
    set_client_name(writer, 'renamed')
  })
  const client_events = subscribe_events(subscriber.receive())
  assert.ok(
    client_events.some((entry) =>
      entry.event === (SUBSCRIPTION_EVENT_CLIENT | SUBSCRIPTION_EVENT_CHANGE) && entry.index === 2
    ),
  )
  expect_error(
    await call(service, subscriber, COMMAND_SUBSCRIBE, 65, (writer) => {
      writer.u32(0x10000)
    }),
    65,
    ERROR_INVALID,
  )
  await call(service, subscriber, COMMAND_SUBSCRIBE, 66, (writer) => writer.u32(0))
  assert.equal(subscription_snapshot(service.state)['0'], 0)
  await call(service, actor, COMMAND_SET_SINK_VOLUME, 67, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.cvolume({ channels: 1, values: [VOLUME_NORM] })
  })
  assert.deepEqual(subscribe_events(subscriber.receive()), [])
  await service.stop()
})
test('malformed frames close only the offending connection', async () => {
  const { service, transport } = await setup()
  const healthy = make_peer(transport)
  await authenticate(service, healthy, { name: 'healthy' })
  const broken = make_peer(transport)
  await authenticate(service, broken, { name: 'broken' })
  const zero = new Uint8Array(20)
  const failure = transport.client_write(broken.conn, zero)
  assert.equal(failure, null)
  await service.tick()
  const broken_frames = broken.receive()
  assert.equal(broken_frames.filter((frame) => frame.kind === 'packet').length, 0)
  assert.equal(service.connections.length, 1)
  const info = reply_of(await call(service, healthy, COMMAND_GET_SERVER_INFO, 70), 70)
  assert.equal(str(info.reader), 'dominux')

  const malformed_packet = make_peer(transport)
  await authenticate(service, malformed_packet, { name: 'malformed' })
  const bad = encode_frame(packet_frame(Uint8Array.from([0x4c, 0, 0, 0])))
  transport.client_write(malformed_packet.conn, bad)
  await service.tick()
  malformed_packet.receive()
  assert.equal(service.connections.length, 1)
  const still_good = reply_of(await call(service, healthy, COMMAND_STAT, 71), 71)
  assert.equal(u32(still_good.reader), 0)
  await service.stop()
})
test('all generated frames use packet descriptors and unknown commands answer cleanly', async () => {
  const { service, transport } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer)
  const frames = await call(service, peer, 200, 72, () => {})
  expect_error(frames, 72, ERROR_NOTSUPPORTED)
  const empty = await call(service, peer, COMMAND_GET_SERVER_INFO, 73, () => {})
  assert.ok(reply_of(empty, 73).reader.eof() === false)
  await service.stop()
})
