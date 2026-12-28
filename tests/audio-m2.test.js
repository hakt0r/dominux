// audio M2 — cards/profiles/ports, null modules, moves, buffers, hotplug, idle and persistence.

import { test, assert } from 'test:runner'
import { DEFAULT_DEVICE, DEFAULT_SINK, DEFAULT_SOURCE, create_fake_engine } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import { add_client } from '../src/audio/service/state.js'
import { dispatch_request } from '../src/audio/pulse/dispatch.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  COMMAND_CREATE_PLAYBACK_STREAM,
  COMMAND_GET_CARD_INFO,
  COMMAND_SET_DEFAULT_SINK,
  COMMAND_GET_CARD_INFO_LIST,
  COMMAND_GET_MODULE_INFO_LIST,
  COMMAND_LOAD_MODULE,
  COMMAND_REPLY,
  COMMAND_SET_CARD_PROFILE,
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

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const MAX_U32 = 0xffffffff
const STEREO = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
const SPEC = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
const NORM_VOLUME = { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] }

const CARD_DEVICE = {
  id: 10,
  name: 'alsa_card.test',
  description: 'Test Card',
  class: 'Audio/Device',
  formFactor: 'speaker',
  profile: 1,
  profiles: [
    { index: 0, name: 'off', description: 'Off', available: 2 },
    {
      index: 1,
      name: 'analog-stereo',
      description: 'Analog Stereo',
      available: 2,
      sinks: [{ name: 'alsa_output.test.analog-stereo', description: 'Speaker', priority: 100 }],
      sources: [],
    },
  ],
  ports: [
    { index: 0, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
    { index: 1, direction: 1, device: 0, name: '[Out] Headphones', description: 'Headphones', available: 2, active: false },
    { index: 2, direction: 0, device: 0, name: '[In] Mic', description: 'Microphone', available: 2, active: true },
  ],
}

const SINK = {
  ...DEFAULT_SINK,
  id: 1,
  name: 'alsa_output.test.analog-stereo',
  description: 'Test Output',
  device: 10,
}

const SECOND_SINK = {
  ...DEFAULT_SINK,
  id: 2,
  name: 'alsa_output.second.analog-stereo',
  description: 'Second Output',
  device: 10,
}

const SOURCE = {
  ...DEFAULT_SOURCE,
  id: 3,
  name: 'alsa_input.test.analog-stereo',
  description: 'Test Input',
  device: 10,
}

const take = (result) => {
  assert.ok(result.ok, result.error?.message)
  return result.value
}

const make_service = async (options = {}) => {
  const engine = options.engine ?? create_fake_engine({
    devices: [CARD_DEVICE],
    sinks: [SINK, SECOND_SINK],
    sources: [SOURCE],
  })
  const service = await create_service({
    config: options.config ?? {},
    engine,
    transport: create_memory_transport({ peer_uid: UID }),
    cookie: COOKIE,
    uid: UID,
    env: { USER: 'tester', HOSTNAME: 'host' },
    hotplug: options.hotplug,
    hotplug_scan: options.hotplug_scan,
    hotplug_interval_ms: options.hotplug_interval_ms,
    now: options.now,
  })
  assert.ok(!(service instanceof Error), service?.message)
  const client = add_client(service.state, { name: 'probe' })
  const channels = { playback: 0, record: 0 }
  const context = {
    service,
    state: service.state,
    engine,
    config: service.config,
    session: {
      version: 35,
      allocate_channel: (direction) => {
        const value = channels[direction]
        channels[direction] += 1
        return value
      },
    },
    client,
    now_ms: 0,
  }
  return { service, engine, client, context }
}

const invoke = async (context, command, build = () => {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(77)
  build(writer)
  const bytes = writer.bytes()
  assert.ok(bytes instanceof Uint8Array)
  return dispatch_request(context, bytes)
}

const reply_reader = (result) => {
  const bytes = result.reply
  assert.ok(bytes instanceof Uint8Array)
  const reader = create_reader(bytes)
  assert.equal(take(reader.read_u32()), COMMAND_REPLY)
  assert.equal(take(reader.read_u32()), 77)
  return reader
}

const expect_error = async (context, command, build, code) => {
  const result = await invoke(context, command, build)
  assert.equal(result.ok, true)
  assert.equal(result.error, code)
  return result
}

const build_playback = (writer, options = {}) => {
  writer.sample_spec(options.spec ?? SPEC)
  writer.channel_map(options.map ?? STEREO)
  writer.u32(INVALID_INDEX)
  writer.string(options.sink_name ?? null)
  writer.u32(MAX_U32)
  writer.boolean(false)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(0)
  writer.cvolume(options.volume ?? NORM_VOLUME)
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.proplist(options.proplist ?? new Map([
    ['application.name', options.app ?? 'Music'],
    ['media.name', options.media ?? 'Song'],
  ]))
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.u8(0)
}

const decode_card = (reader) => {
  const index = take(reader.read_u32())
  const name = take(reader.read_string())
  const module = take(reader.read_u32())
  const driver = take(reader.read_string())
  const profile_count = take(reader.read_u32())
  const profiles = []
  for (let at = 0; at < profile_count; at += 1) {
    const pname = take(reader.read_string())
    const description = take(reader.read_string())
    const n_sinks = take(reader.read_u32())
    const n_sources = take(reader.read_u32())
    const priority = take(reader.read_u32())
    const available = take(reader.read_u32())
    profiles.push({ name: pname, description, n_sinks, n_sources, priority, available })
  }
  const active_profile = take(reader.read_string())
  const proplist = take(reader.read_proplist())
  const port_count = take(reader.read_u32())
  const ports = []
  for (let at = 0; at < port_count; at += 1) {
    const pname = take(reader.read_string())
    const description = take(reader.read_string())
    const priority = take(reader.read_u32())
    const available = take(reader.read_u32())
    const direction = take(reader.read_u8())
    take(reader.read_proplist())
    const n_profiles = take(reader.read_u32())
    for (let i = 0; i < n_profiles; i += 1) take(reader.read_string())
    const latency_offset = take(reader.read_s64())
    const availability_group = take(reader.read_string())
    const type = take(reader.read_u32())
    ports.push({ name: pname, description, priority, available, direction, latency_offset, availability_group, type })
  }
  return { index, name, module, driver, profiles, active_profile, proplist, ports }
}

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
