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
test('control ops move, buffer attributes, suspend, status, xruns and hotplug', async () => {
  let now = 0
  let scan = [{ card: 0, id: 'test' }]
  const { service, engine, context } = await make_service({
    hotplug_scan: () => scan,
    hotplug_interval_ms: 0,
    now: () => now,
    config: { suspend_timeout_ms: 0 },
  })
  const created = await invoke(context, COMMAND_CREATE_PLAYBACK_STREAM, (writer) => build_playback(writer))
  assert.equal(created.error, undefined)
  assert.equal(service.state.sink_inputs.size, 1)

  const moved = await service.control({ op: 'move', index: 0, device: SECOND_SINK.name })
  assert.equal(moved.ok, true)
  assert.equal(service.state.sink_inputs.get(0).target_name, SECOND_SINK.name)
  assert.equal(engine.streams()[0].target, SECOND_SINK.name)

  const attrs = await service.control({ op: 'set_buffer_attr', index: 0, attr: { maxlength: 4096 } })
  assert.equal(attrs.ok, true)
  assert.equal(service.state.sink_inputs.get(0).buffer_attr.maxlength, 4096)
  assert.equal(engine.streams()[0].capacity_bytes, 4096)

  const suspended = await service.control({ op: 'suspend', kind: 'sink', index: 0, suspend: true })
  assert.equal(suspended.ok, true)
  assert.equal(service.state.sinks.get(0).state, 2)
  assert.equal(engine.sinks()[0].state, 1)
  const resumed = await service.control({ op: 'suspend', kind: 'sink', index: 0, suspend: false })
  assert.equal(resumed.ok, true)
  assert.equal(service.state.sinks.get(0).state, 0)
  assert.equal(engine.sinks()[0].state, 3)

  const original_events = engine.events
  engine.events = () => [{ kind: 4, id: 0, a: 0, b: 0, flags: 0 }]
  await service.tick()
  engine.events = original_events
  const status = await service.control({ op: 'status' })
  assert.equal(status.ok, true)
  assert.equal(status.stats.xruns, 1)
  assert.equal(status.cards, 1)
  assert.equal(status.modules, 1)

  await service.tick()
  engine.add_endpoint('sink', { id: 50, name: 'alsa_output.hotplugged', description: 'Hotplug' })
  scan = [{ card: 0, id: 'test' }, { card: 1, id: 'hot' }]
  await service.tick()
  assert.ok([...service.state.sinks.values()].some((entry) => entry.name === 'alsa_output.hotplugged'))
  assert.equal(service.state.cards.size, 1)

  const protocol_suspend = await invoke(context, COMMAND_SUSPEND_SINK, (writer) => {
    writer.u32(0)
    writer.string(null)
    writer.boolean(true)
  })
  assert.equal(protocol_suspend.error, undefined)
  assert.equal(service.state.sinks.get(0).state, 2)
  await service.stop()
})
test('Idle suspend runs after the configured timeout and resumes on activity', async () => {
  let now = 0
  const { service, engine } = await make_service({
    hotplug: false,
    now: () => now,
    config: { suspend_timeout_ms: 100 },
  })
  await service.tick()
  now = 200
  await service.tick()
  assert.equal(service.state.sinks.get(0).state, 2)
  assert.equal(engine.sinks()[0].state, 1)
  await note_activity(service, SINK.name, now)
  assert.equal(service.state.sinks.get(0).state, 0)
  assert.equal(engine.sinks()[0].state, 3)
  await service.stop()
})
test('flat volumes raise the target device from the stream volume only when enabled', async () => {
  const enabled = await make_service({ hotplug: false, config: { flat_volumes: true } })
  await invoke(enabled.context, COMMAND_CREATE_PLAYBACK_STREAM, (writer) => build_playback(writer))
  const raised = await enabled.service.control({
    op: 'set_volume',
    kind: 'stream',
    index: 0,
    percent: 50,
  })
  assert.equal(raised.ok, true)
  assert.deepEqual(enabled.engine.sinks()[0].volume, [0.125, 0.125])
  assert.equal(enabled.service.state.sinks.get(0).volume.values[0], 0x8000)
  await enabled.service.stop()

  const disabled = await make_service({ hotplug: false, config: {} })
  await invoke(disabled.context, COMMAND_CREATE_PLAYBACK_STREAM, (writer) => build_playback(writer))
  const plain = await disabled.service.control({ op: 'set_volume', kind: 'stream', index: 0, percent: 50 })
  assert.equal(plain.ok, true)
  assert.deepEqual(disabled.engine.sinks()[0].volume, [1, 1])
  await disabled.service.stop()
})
test('persisted device profile/port and per-app stream defaults restore on load', async () => {
  const { service, engine, context } = await make_service({ hotplug: false })
  await apply_persisted_state(service, {
    version: 1,
    default_sink: SINK.name,
    default_source: SOURCE.name,
    sinks: {},
    sources: {},
    devices: {
      'alsa_card.test': { profile: 0, ports: { input: '[In] Mic', output: '[Out] Headphones' } },
    },
    streams: {
      Music: { volume: { channels: 2, values: [0x8000, 0x8000] }, mute: true },
    },
  }, () => {})
  assert.equal(engine.devices()[0].profile, 0)
  assert.equal(engine.devices()[0].ports[1].active, true)
  assert.equal(service.state.sinks.get(0).active_port, '[Out] Headphones')

  await invoke(context, COMMAND_CREATE_PLAYBACK_STREAM, (writer) => build_playback(writer, { app: 'Music' }))
  const stream = service.state.sink_inputs.get(0)
  assert.deepEqual(stream.cvolume, { channels: 2, values: [0x8000, 0x8000] })
  assert.equal(stream.mute, true)
  assert.deepEqual(engine.streams()[0].volume, [0.125, 0.125])
  assert.equal(engine.streams()[0].mute, true)

  const collected = collect_persisted_state(service)
  assert.deepEqual(collected.streams.Music, {
    volume: { channels: 2, values: [0x8000, 0x8000] },
    mute: true,
  })
  assert.deepEqual(collected.devices['alsa_card.test'], {
    profile: 0,
    ports: { input: '[In] Mic', output: '[Out] Headphones' },
  })
  await service.stop()
})
test('control target lookup falls back to the default sink and resolves named endpoints', async () => {
  const { service, engine } = await make_service({ hotplug: false })
  const loaded = await service.control({ op: 'load_module', name: 'module-null-sink', argument: 'sink_name=hw_null' })
  assert.equal(loaded.ok, true)
  const defaulted = await service.control({ op: 'set_default', name: 'hw_null', source: false })
  assert.equal(defaulted.ok, true)
  const volume = await service.control({ op: 'set_volume', kind: 'sink', percent: 40 })
  assert.equal(volume.ok, true)
  const sink = engine.sinks().find((entry) => entry.name === 'hw_null')
  assert.ok(sink !== undefined)
  assert.ok(sink.volume[0] > 0 && sink.volume[0] < 0.1)
  const muted = await service.control({ op: 'set_mute', kind: 'sink', mute: true })
  assert.equal(muted.ok, true)
  assert.equal(engine.sinks().find((entry) => entry.name === 'hw_null').mute, true)
  const named = await service.control({ op: 'set_volume', kind: 'sink', name: 'hw_null', percent: 50 })
  assert.equal(named.ok, true)
  await service.stop()
})
test('default engine device metadata stays compatible with M1 helpers', () => {
  assert.equal(DEFAULT_DEVICE.profile, 1)
  assert.equal(DEFAULT_DEVICE.profiles.length >= 2, true)
})
