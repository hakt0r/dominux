// audio M2 — cards/profiles/ports, null modules, moves, buffers, hotplug, idle and persistence.
import { assert, test } from 'test:runner'
import { create_fake_engine, DEFAULT_DEVICE, DEFAULT_SINK, DEFAULT_SOURCE } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import { add_client } from '../src/audio/service/state.js'
import { dispatch_request } from '../src/audio/pulse/dispatch.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  COMMAND_CREATE_PLAYBACK_STREAM,
  COMMAND_GET_CARD_INFO,
  COMMAND_GET_CARD_INFO_LIST,
  COMMAND_GET_MODULE_INFO_LIST,
  COMMAND_LOAD_MODULE,
  COMMAND_REPLY,
  COMMAND_SET_CARD_PROFILE,
  COMMAND_SET_DEFAULT_SINK,
  COMMAND_SET_SINK_PORT,
  COMMAND_SET_SOURCE_PORT,
  COMMAND_SUSPEND_SINK,
  COMMAND_UNLOAD_MODULE,
  ERROR_INVALID,
  ERROR_NOENTITY,
  ERROR_NOTSUPPORTED,
  INVALID_INDEX,
  SAMPLE_S16LE,
  VOLUME_NORM,
} from '../src/audio/pulse/constants.js'
import { create_reader, create_writer } from '../src/audio/pulse/tagstruct.js'
import { plist_get_string } from '../src/audio/pulse/proplist.js'
import { apply_persisted_state, collect_persisted_state } from '../src/audio/persistence.js'
import { note_activity } from '../src/audio/service/idle.js'
import {
  build_playback,
  CARD_DEVICE,
  COOKIE,
  decode_card,
  expect_error,
  invoke,
  make_service,
  MAX_U32,
  NORM_VOLUME,
  reply_reader,
  SECOND_SINK,
  SINK,
  SOURCE,
  SPEC,
  STEREO,
  take,
  UID,
} from './audio-m2-helpers.js'
test('card info/list, profile and port handlers expose and mutate device state', async () => {
  const { service, engine, context } = await make_service()
  assert.equal(service.state.cards.size, 1)
  const sink = [...service.state.sinks.values()][0]
  const source = [...service.state.sources.values()].find((entry) => entry.monitor_of === INVALID_INDEX)
  assert.equal(sink.card, 0)
  assert.equal(sink.ports.length, 2)
  assert.equal(source.ports.length, 1)

  const info = await invoke(context, COMMAND_GET_CARD_INFO, (writer) => {
    writer.u32(0)
    writer.string(null)
  })
  const card = decode_card(reply_reader(info))
  assert.equal(card.index, 0)
  assert.equal(card.name, 'alsa_card.test')
  assert.equal(card.module, INVALID_INDEX)
  assert.equal(card.driver, 'dominux-audio')
  assert.deepEqual(card.profiles.map((entry) => entry.name), ['off', 'analog-stereo'])
  assert.equal(card.profiles[0].available, 1)
  assert.equal(card.profiles[0].n_sinks, 0)
  assert.equal(card.profiles[1].n_sinks, 1)
  assert.equal(card.profiles[1].n_sources, 0)
  assert.equal(card.active_profile, 'analog-stereo')
  assert.equal(plist_get_string(card.proplist, 'device.description'), 'Test Card')
  assert.deepEqual(card.ports.map((entry) => entry.name), ['[Out] Speaker', '[Out] Headphones', '[In] Mic'])
  assert.deepEqual(card.ports.map((entry) => entry.direction), [1, 1, 2])

  const list = await invoke(context, COMMAND_GET_CARD_INFO_LIST)
  const list_reader = reply_reader(list)
  assert.equal(decode_card(list_reader).name, 'alsa_card.test')
  assert.ok(list_reader.eof())

  await expect_error(context, COMMAND_GET_CARD_INFO, (writer) => {
    writer.u32(INVALID_INDEX)
    writer.string(null)
  }, ERROR_INVALID)
  await expect_error(context, COMMAND_GET_CARD_INFO, (writer) => {
    writer.u32(0)
    writer.string('alsa_card.test')
  }, ERROR_INVALID)
  await expect_error(context, COMMAND_GET_CARD_INFO, (writer) => {
    writer.u32(9)
    writer.string(null)
  }, ERROR_NOENTITY)

  const set_profile = await invoke(context, COMMAND_SET_CARD_PROFILE, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.string('off')
  })
  assert.equal(set_profile.error, undefined)
  assert.equal(engine.devices()[0].profile, 0)
  assert.equal(service.state.cards.get(0).active_profile, 0)
  await expect_error(context, COMMAND_SET_CARD_PROFILE, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.string('ghost')
  }, ERROR_NOENTITY)
  await expect_error(context, COMMAND_SET_CARD_PROFILE, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.string(null)
  }, ERROR_INVALID)

  const set_port = await invoke(context, COMMAND_SET_SINK_PORT, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.string('[Out] Headphones')
  })
  assert.equal(set_port.error, undefined)
  assert.equal(engine.devices()[0].ports[1].active, true)
  assert.equal(engine.devices()[0].ports[0].active, false)
  assert.equal(service.state.sinks.get(0).active_port, '[Out] Headphones')
  await expect_error(context, COMMAND_SET_SINK_PORT, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.string('[Out] Ghost')
  }, ERROR_NOENTITY)
  await expect_error(context, COMMAND_SET_SINK_PORT, (writer) => {
    writer.u32(0)
    writer.string('alsa_output.test.analog-stereo')
    writer.string('[Out] Speaker')
  }, ERROR_INVALID)

  const source_port = await invoke(context, COMMAND_SET_SOURCE_PORT, (writer) => {
    writer.u32(INVALID_INDEX)
    writer.string('alsa_input.test.analog-stereo')
    writer.string('[In] Mic')
  })
  assert.equal(source_port.error, undefined)
  assert.equal(service.state.sources.get(0).active_port, '[In] Mic')
  assert.equal(service.state_dirty, true)
  await service.stop()
})
test('null sink and source modules load, list, switch defaults and unload cleanly', async () => {
  const { service, engine, context } = await make_service({ config: {}, hotplug: false })
  const load_sink = await invoke(context, COMMAND_LOAD_MODULE, (writer) => {
    writer.string('module-null-sink')
    writer.string('sink_name=nullout rate=44100 channels=1')
  })
  assert.equal(take(reply_reader(load_sink).read_u32()), 1)
  const null_sink = [...service.state.sinks.values()].find((entry) => entry.name === 'nullout')
  assert.ok(null_sink !== undefined)
  assert.equal(null_sink.module, 1)
  assert.equal(null_sink.sample_spec.rate, 44100)
  assert.equal(null_sink.sample_spec.channels, 1)
  assert.equal(service.state.sources.get(null_sink.monitor_source).name, 'nullout.monitor')
  assert.ok(engine.sinks().some((entry) => entry.name === 'nullout'))

  const load_source = await invoke(context, COMMAND_LOAD_MODULE, (writer) => {
    writer.string('module-null-source')
    writer.string('source_name=nullin')
  })
  assert.equal(take(reply_reader(load_source).read_u32()), 2)
  assert.ok(engine.sources().some((entry) => entry.name === 'nullin'))

  const modules = reply_reader(await invoke(context, COMMAND_GET_MODULE_INFO_LIST))
  const first = take(modules.read_u32())
  assert.equal(first, 0)
  take(modules.read_string())
  take(modules.read_string())
  take(modules.read_u32())
  take(modules.read_proplist())
  assert.equal(take(modules.read_u32()), 1)
  assert.equal(take(modules.read_string()), 'module-null-sink')
  assert.equal(take(modules.read_string()), 'sink_name=nullout rate=44100 channels=1')

  const defaulted = await invoke(context, COMMAND_SET_DEFAULT_SINK, (writer) => {
    writer.string('nullout')
  })
  assert.equal(defaulted.error, undefined)
  assert.equal(service.state.server.default_sink, 'nullout')
  await expect_error(context, COMMAND_SET_DEFAULT_SINK, (writer) => {
    writer.string('ghost-sink')
  }, ERROR_NOENTITY)

  await expect_error(context, COMMAND_LOAD_MODULE, (writer) => {
    writer.string('module-combine-sink')
    writer.string('')
  }, ERROR_NOTSUPPORTED)
  await expect_error(context, COMMAND_LOAD_MODULE, (writer) => {
    writer.string('module-null-sink')
    writer.string('rate=1')
  }, ERROR_INVALID)

  const unloaded = await invoke(context, COMMAND_UNLOAD_MODULE, (writer) => writer.u32(1))
  assert.equal(unloaded.error, undefined)
  assert.equal([...service.state.sinks.values()].some((entry) => entry.name === 'nullout'), false)
  assert.equal([...service.state.sources.values()].some((entry) => entry.name === 'nullout.monitor'), false)
  assert.equal(engine.sinks().some((entry) => entry.name === 'nullout'), false)
  await expect_error(context, COMMAND_UNLOAD_MODULE, (writer) => writer.u32(0), ERROR_INVALID)
  await expect_error(context, COMMAND_UNLOAD_MODULE, (writer) => writer.u32(99), ERROR_NOENTITY)
  await service.stop()
})
