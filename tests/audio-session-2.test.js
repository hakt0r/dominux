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
test('sink/source introspection, lookup, defaults, volume and mute', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer)

  const sink_list = reply_of(await call(service, peer, COMMAND_GET_SINK_INFO_LIST, 20), 20)
  const sinks = []
  while (!sink_list.reader.eof()) sinks.push(decode_endpoint(sink_list.reader))
  assert.equal(sinks.length, 1)
  const sink = sinks[0]
  assert.equal(sink.index, 0)
  assert.equal(sink.name, 'alsa_output.dummy.analog-stereo')
  assert.equal(sink.description, 'Dummy Output')
  assert.deepEqual(sink.sample_spec, { format: SAMPLE_S16LE, channels: 2, rate: 48000 })
  assert.deepEqual(sink.volume, { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] })
  assert.equal(sink.mute, false)
  assert.equal(sink.monitor_index, 1)
  assert.equal(sink.monitor_name, 'alsa_output.dummy.analog-stereo.monitor')
  assert.equal(sink.state, 0)
  assert.equal(sink.flags, 0)
  assert.equal(sink.ports.length, 0)
  assert.equal(sink.active_port, null)
  assert.equal(sink.formats.length, 1)
  assert.equal(sink.formats[0].encoding, ENCODING_PCM)
  assert.equal(plist_get_string(sink.proplist, 'device.description'), 'Dummy Output')

  const source_list = reply_of(await call(service, peer, COMMAND_GET_SOURCE_INFO_LIST, 21), 21)
  const sources = []
  while (!source_list.reader.eof()) sources.push(decode_endpoint(source_list.reader))
  assert.equal(sources.length, 2)
  assert.equal(sources[0].name, 'alsa_input.dummy.analog-stereo')
  assert.equal(sources[0].monitor_index, INVALID_INDEX)
  assert.equal(sources[1].name, 'alsa_output.dummy.analog-stereo.monitor')
  assert.equal(sources[1].monitor_index, 0)
  assert.equal(sources[1].monitor_name, 'alsa_output.dummy.analog-stereo')

  const by_index = reply_of(
    await call(service, peer, COMMAND_GET_SINK_INFO, 22, (writer) => {
      writer.u32(0)
      writer.string(null)
    }),
    22,
  )
  assert.equal(decode_endpoint(by_index.reader).name, sink.name)
  assert.ok(by_index.reader.eof())

  const by_name = reply_of(
    await call(service, peer, COMMAND_GET_SINK_INFO, 23, (writer) => {
      writer.u32(INVALID_INDEX)
      writer.string(sink.name)
    }),
    23,
  )
  assert.equal(decode_endpoint(by_name.reader).index, 0)
  assert.ok(by_name.reader.eof())

  const default_sink_info = reply_of(
    await call(service, peer, COMMAND_GET_SINK_INFO, 24, (writer) => {
      writer.u32(INVALID_INDEX)
      writer.string(null)
    }),
    24,
  )
  assert.equal(decode_endpoint(default_sink_info.reader).index, 0)
  expect_error(
    await call(service, peer, COMMAND_GET_SINK_INFO, 25, (writer) => {
      writer.u32(INVALID_INDEX)
      writer.string('ghost')
    }),
    25,
    ERROR_NOENTITY,
  )
  expect_error(
    await call(service, peer, COMMAND_GET_SOURCE_INFO, 26, (writer) => {
      writer.u32(99)
      writer.string(null)
    }),
    26,
    ERROR_NOENTITY,
  )

  const source_info = reply_of(
    await call(service, peer, COMMAND_GET_SOURCE_INFO, 27, (writer) => {
      writer.u32(1)
      writer.string(null)
    }),
    27,
  )
  const monitor = decode_endpoint(source_info.reader)
  assert.equal(monitor.index, 1)
  assert.equal(monitor.monitor_index, 0)
  assert.ok(source_info.reader.eof())

  const lookup_sink = reply_of(
    await call(service, peer, COMMAND_LOOKUP_SINK, 28, (writer) => {
      writer.string(sink.name)
    }),
    28,
  )
  assert.equal(u32(lookup_sink.reader), 0)
  expect_error(
    await call(service, peer, COMMAND_LOOKUP_SINK, 29, (writer) => {
      writer.string('ghost')
    }),
    29,
    ERROR_NOENTITY,
  )
  const lookup_source = reply_of(
    await call(service, peer, COMMAND_LOOKUP_SOURCE, 30, (writer) => {
      writer.string(sources[1].name)
    }),
    30,
  )
  assert.equal(u32(lookup_source.reader), 1)

  const set_volume = await call(service, peer, COMMAND_SET_SINK_VOLUME, 31, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.cvolume({ channels: 2, values: [0x4000, 0x8000] })
  })
  const ack = reply_of(set_volume, 31)
  assert.ok(ack.reader.eof())
  assert.deepEqual(engine.sinks()[0].volume, [0.015625, 0.125])
  const after_volume = reply_of(await call(service, peer, COMMAND_GET_SINK_INFO_LIST, 32), 32)
  const updated = decode_endpoint(after_volume.reader)
  assert.deepEqual(updated.volume, { channels: 2, values: [0x4000, 0x8000] })

  await call(service, peer, COMMAND_SET_SINK_VOLUME, 33, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.cvolume({ channels: 1, values: [VOLUME_NORM] })
  })
  assert.deepEqual(engine.sinks()[0].volume, [1, 1])
  await call(service, peer, COMMAND_SET_SINK_MUTE, 34, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.boolean(true)
  })
  assert.equal(engine.sinks()[0].mute, true)
  await call(service, peer, COMMAND_SET_SOURCE_VOLUME, 35, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.cvolume({ channels: 1, values: [0x8000] })
  })
  assert.deepEqual(engine.sources()[0].volume, [0.125, 0.125])
  await call(service, peer, COMMAND_SET_SOURCE_MUTE, 36, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.boolean(true)
  })
  assert.equal(engine.sources()[0].mute, true)

  expect_error(
    await call(service, peer, COMMAND_SET_DEFAULT_SINK, 37, (writer) => {
      writer.string('ghost')
    }),
    37,
    ERROR_NOENTITY,
  )
  const default_set = reply_of(
    await call(service, peer, COMMAND_SET_DEFAULT_SINK, 38, (writer) => {
      writer.string(sink.name)
    }),
    38,
  )
  assert.ok(default_set.reader.eof())
  assert.equal((await engine.snapshot()).sink, sink.name)
  const server_after = reply_of(await call(service, peer, COMMAND_GET_SERVER_INFO, 39), 39)
  const fields = [
    str(server_after.reader),
    str(server_after.reader),
    str(server_after.reader),
    str(server_after.reader),
  ]
  assert.equal(fields.length, 4)
  assert.deepEqual(sample_spec(server_after.reader), { format: SAMPLE_S16LE, channels: 2, rate: 48000 })
  assert.equal(str(server_after.reader), sink.name)
  assert.equal(str(server_after.reader), 'alsa_input.dummy.analog-stereo')
  const default_source = reply_of(
    await call(service, peer, COMMAND_SET_DEFAULT_SOURCE, 40, (writer) => {
      writer.string(sources[0].name)
    }),
    40,
  )
  assert.ok(default_source.reader.eof())
  assert.equal(service.state.server.default_source, sources[0].name)
  const none = reply_of(
    await call(service, peer, COMMAND_SET_DEFAULT_SINK, 41, (writer) => {
      writer.string('@NONE@')
    }),
    41,
  )
  assert.ok(none.reader.eof())
  assert.equal(service.state.server.default_sink, null)
  await service.stop()
})
test('modules and cards replies expose built-in modules and card state', async () => {
  const { service, transport } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer)
  const modules = reply_of(await call(service, peer, COMMAND_GET_MODULE_INFO_LIST, 50), 50)
  const module = (() => {
    const index = u32(modules.reader)
    const name = str(modules.reader)
    const argument = str(modules.reader)
    const used = u32(modules.reader)
    const props = proplist(modules.reader)
    return { index, name, argument, used, props }
  })()
  assert.equal(module.index, 0)
  assert.equal(module.name, 'module-native-protocol-unix')
  assert.ok(modules.reader.eof())
  const info = reply_of(
    await call(service, peer, COMMAND_GET_MODULE_INFO, 51, (writer) => {
      writer.u32(0)
    }),
    51,
  )
  assert.equal(u32(info.reader), 0)
  assert.equal(str(info.reader), 'module-native-protocol-unix')
  expect_error(
    await call(service, peer, COMMAND_GET_MODULE_INFO, 52, (writer) => {
      writer.u32(9)
    }),
    52,
    ERROR_NOENTITY,
  )
  const loaded = reply_of(
    await call(service, peer, COMMAND_LOAD_MODULE, 53, (writer) => {
      writer.string('module-null-sink')
      writer.string('sink_name=test-null')
    }),
    53,
  )
  assert.equal(u32(loaded.reader), 1)
  assert.ok(loaded.reader.eof())
  assert.ok(service.state.sinks.has(
    [...service.state.sinks.values()]
      .find((entry) => entry.name === 'test-null').index,
  ))
  expect_error(
    await call(service, peer, COMMAND_LOAD_MODULE, 54, (writer) => {
      writer.string('module-combine-sink')
      writer.string('')
    }),
    54,
    ERROR_NOTSUPPORTED,
  )
  const cards = reply_of(await call(service, peer, COMMAND_GET_CARD_INFO_LIST, 55), 55)
  assert.equal(u32(cards.reader), 0)
  assert.equal(str(cards.reader), 'alsa_card.dummy')
  expect_error(
    await call(service, peer, COMMAND_GET_CARD_INFO, 56, (writer) => {
      writer.u32(INVALID_INDEX)
      writer.string(null)
    }),
    56,
    ERROR_INVALID,
  )
  expect_error(
    await call(service, peer, COMMAND_GET_CARD_INFO, 57, (writer) => {
      writer.u32(9)
      writer.string(null)
    }),
    57,
    ERROR_NOENTITY,
  )
  await service.stop()
})
