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

export const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
export const UID = 1000
export const MAX_U32 = 0xffffffff
export const STEREO = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
export const SPEC = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
export const NORM_VOLUME = { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] }

export const CARD_DEVICE = {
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
    {
      index: 1,
      direction: 1,
      device: 0,
      name: '[Out] Headphones',
      description: 'Headphones',
      available: 2,
      active: false,
    },
    { index: 2, direction: 0, device: 0, name: '[In] Mic', description: 'Microphone', available: 2, active: true },
  ],
}

export const SINK = {
  ...DEFAULT_SINK,
  id: 1,
  name: 'alsa_output.test.analog-stereo',
  description: 'Test Output',
  device: 10,
}

export const SECOND_SINK = {
  ...DEFAULT_SINK,
  id: 2,
  name: 'alsa_output.second.analog-stereo',
  description: 'Second Output',
  device: 10,
}

export const SOURCE = {
  ...DEFAULT_SOURCE,
  id: 3,
  name: 'alsa_input.test.analog-stereo',
  description: 'Test Input',
  device: 10,
}

export const take = (result) => {
  assert.ok(result.ok, result.error?.message)
  return result.value
}

export const make_service = async (options = {}) => {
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

export const invoke = async (context, command, build = () => {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(77)
  build(writer)
  const bytes = writer.bytes()
  assert.ok(bytes instanceof Uint8Array)
  return dispatch_request(context, bytes)
}

export const reply_reader = (result) => {
  const bytes = result.reply
  assert.ok(bytes instanceof Uint8Array)
  const reader = create_reader(bytes)
  assert.equal(take(reader.read_u32()), COMMAND_REPLY)
  assert.equal(take(reader.read_u32()), 77)
  return reader
}

export const expect_error = async (context, command, build, code) => {
  const result = await invoke(context, command, build)
  assert.equal(result.ok, true)
  assert.equal(result.error, code)
  return result
}

export const build_playback = (writer, options = {}) => {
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
  writer.proplist(
    options.proplist ?? new Map([
      ['application.name', options.app ?? 'Music'],
      ['media.name', options.media ?? 'Song'],
    ]),
  )
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.u8(0)
}

export const decode_card = (reader) => {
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
