// audio session — Pulse handshake, server/client info, devices, defaults and subscriptions.

import { test, assert } from 'test:runner'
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
  COMMAND_GET_SOURCE_INFO,
  COMMAND_GET_SOURCE_INFO_LIST,
  COMMAND_GET_SINK_INFO,
  COMMAND_GET_SINK_INFO_LIST,
  COMMAND_GET_SERVER_INFO,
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

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const SERVER_COOKIE = 0x11223344

const u32 = (reader) => {
  const result = reader.read_u32()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const u8 = (reader) => {
  const result = reader.read_u8()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const bool = (reader) => {
  const result = reader.read_boolean()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const str = (reader) => {
  const result = reader.read_string()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const usec = (reader) => {
  const result = reader.read_usec()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const volume_value = (reader) => {
  const result = reader.read_volume()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const sample_spec = (reader) => {
  const result = reader.read_sample_spec()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const channel_map = (reader) => {
  const result = reader.read_channel_map()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const cvolume = (reader) => {
  const result = reader.read_cvolume()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const proplist = (reader) => {
  const result = reader.read_proplist()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const format_info = (reader) => {
  const result = reader.read_format_info()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const set_client_name = (writer, name) => {
  writer.proplist(new Map([['application.name', name]]))
}

const setup = async (options = {}) => {
  const transport = options.transport ?? create_memory_transport({ peer_uid: UID })
  const engine = options.engine ?? create_fake_engine(options.engine_options ?? {})
  const service = await create_service({
    config: { latency_preset: 'normal', sample_rate: 48000 },
    transport,
    engine,
    cookie: COOKIE,
    uid: UID,
    server_cookie: SERVER_COOKIE,
    env: { USER: 'tester', HOSTNAME: 'audio-host' },
    ...(options.service ?? {}),
    ...(options.engine === undefined ? {} : { engine: options.engine }),
  })
  assert.ok(!(service instanceof Error), service?.message)
  return { service, transport, engine }
}

const make_peer = (transport, listener = 'pulse', options = {}) => {
  const conn = transport.connect(listener, { peer_uid: UID, ...options })
  assert.ok(!(conn instanceof Error), conn?.message)
  const reader = stream_reader()
  const frames = []
  const receive = () => {
    for (;;) {
      const chunk = transport.client_receive(conn, 1 << 20)
      if (chunk === null) break
      if (chunk.bytes.length > 0) {
        const failure = reader.feed(chunk.bytes, chunk.fds)
        assert.equal(failure, null, failure?.message)
      }
      for (;;) {
        const next = reader.next()
        if (!next.ok) {
          assert.equal(next.partial, true, next.error?.message)
          break
        }
        frames.push(next.value)
      }
      if (chunk.eof) break
    }
    return frames.splice(0)
  }
  const send = (payload, fds = []) => {
    const framed = encode_frame(packet_frame(payload))
    assert.ok(!(framed instanceof Error), framed?.message)
    const failure = transport.client_write(conn, framed, fds)
    assert.equal(failure, null, failure?.message)
  }
  return { conn, receive, send }
}

const open_packet = (frame) => {
  assert.equal(frame.kind, 'packet')
  const reader = tag_reader(frame.payload)
  const command = u32(reader)
  const tag = u32(reader)
  return { command, tag, reader }
}

const call = async (service, peer, command, tag, build = () => {}, options = {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(tag)
  build(writer)
  const payload = writer.bytes()
  assert.ok(!(payload instanceof Error), payload?.message)
  peer.send(payload)
  await service.tick()
  return options.tick_again === true ? (await service.tick(), peer.receive()) : peer.receive()
}

const reply_of = (frames, tag) => {
  const frame = frames.find((entry) => {
    if (entry.kind !== 'packet') return false
    const opened = open_packet(entry)
    return opened.command === COMMAND_REPLY && opened.tag === tag
  })
  assert.ok(frame !== undefined, `missing reply tag ${tag}`)
  return open_packet(frame)
}

const expect_error = (frames, tag, code) => {
  const frame = frames.find((entry) => {
    if (entry.kind !== 'packet') return false
    const opened = open_packet(entry)
    return opened.command === COMMAND_ERROR && opened.tag === tag
  })
  assert.ok(frame !== undefined, `missing error reply tag ${tag}`)
  const opened = open_packet(frame)
  assert.equal(u32(opened.reader), code)
  assert.ok(opened.reader.eof())
}

const authenticate = async (service, peer, options = {}) => {
  const version = options.version ?? 35
  const memfd = options.memfd === true
  const shm = options.shm === true
  peer.send(encode_auth_request({
    tag: 1,
    cookie: options.cookie ?? COOKIE,
    version,
    shm,
    memfd,
  }))
  await service.tick()
  const auth_frames = peer.receive()
  if (options.expect_denied === true) return { auth_frames }
  assert.equal(auth_frames.length, 1)
  const reply = open_packet(auth_frames[0])
  assert.equal(reply.command, COMMAND_REPLY)
  assert.equal(reply.tag, 1)
  const packed = u32(reply.reader)
  assert.ok(reply.reader.eof())
  const name = options.name ?? 'paplay'
  const props = version >= 13 ? new Map([['application.name', name]]) : null
  peer.send(encode_client_name(version >= 13
    ? { tag: 2, version, proplist: props }
    : { tag: 2, version, name }))
  await service.tick()
  const frames = peer.receive()
  const name_reply = reply_of(frames, 2)
  let client_index = null
  if (version >= 13) client_index = u32(name_reply.reader)
  assert.ok(name_reply.reader.eof())
  return { packed, frames, client_index }
}

const decode_client = (reader, version = 35) => {
  const index = u32(reader)
  const name = str(reader)
  const module = u32(reader)
  const driver = str(reader)
  const props = version >= 13 ? proplist(reader) : null
  return { index, name, module, driver, proplist: props }
}

const decode_endpoint = (reader) => {
  const endpoint = {
    index: u32(reader),
    name: str(reader),
    description: str(reader),
    sample_spec: sample_spec(reader),
    channel_map: channel_map(reader),
    module: u32(reader),
    volume: cvolume(reader),
    mute: bool(reader),
    monitor_index: u32(reader),
    monitor_name: str(reader),
    latency: usec(reader),
    driver: str(reader),
    flags: u32(reader),
  }
  endpoint.proplist = proplist(reader)
  endpoint.requested_latency = usec(reader)
  endpoint.base_volume = volume_value(reader)
  endpoint.state = u32(reader)
  endpoint.volume_steps = u32(reader)
  endpoint.card = u32(reader)
  const port_count = u32(reader)
  endpoint.ports = []
  for (let index = 0; index < port_count; index += 1) {
    endpoint.ports.push({
      name: str(reader),
      description: str(reader),
      priority: u32(reader),
      available: u32(reader),
      availability_group: str(reader),
      type: u32(reader),
    })
  }
  endpoint.active_port = str(reader)
  const format_count = u8(reader)
  endpoint.formats = []
  for (let index = 0; index < format_count; index += 1) endpoint.formats.push(format_info(reader))
  return endpoint
}

const subscribe_events = (frames) => frames
  .filter((frame) => frame.kind === 'packet')
  .map((frame) => {
    const reader = tag_reader(frame.payload)
    const command = u32(reader)
    if (command !== COMMAND_SUBSCRIBE_EVENT) return null
    const tag = u32(reader)
    return { tag, event: u32(reader), index: u32(reader) }
  })
  .filter((entry) => entry !== null)

test('auth handshake negotiates version, shm/memfd and metadata fds', async () => {
  const captured = []
  const engine = create_fake_engine()
  const original_shm = engine.create_shm
  engine.create_shm = (size) => {
    const pool = original_shm(size)
    captured.push(pool)
    return pool
  }
  const { service, transport } = await setup({ engine })
  const peer = make_peer(transport)
  const result = await authenticate(service, peer, { shm: true, memfd: true, name: 'paplay' })
  assert.equal(result.packed, (0xc0000023) >>> 0)
  assert.equal(result.client_index, 0)
  const register = result.frames.find((frame) => {
    if (frame.kind !== 'packet') return false
    return open_packet(frame).command === COMMAND_REGISTER_MEMFD_SHMID
  })
  assert.ok(register !== undefined)
  const opened = open_packet(register)
  assert.equal(opened.tag, INVALID_INDEX)
  assert.equal(u32(opened.reader), 1)
  assert.ok(opened.reader.eof())
  assert.deepEqual(register.fds, [captured[0].fd])
  assert.equal(plist_get_string(service.state.clients.get(0).proplist, 'application.name'), 'paplay')

  const legacy = make_peer(transport)
  const legacy_result = await authenticate(service, legacy, { version: 12, name: 'legacy' })
  assert.equal(legacy_result.packed, 35)
  assert.equal(legacy_result.client_index, null)
  assert.equal(plist_get_string(service.state.clients.get(1).proplist, 'application.name'), 'legacy')

  const denied_peer = make_peer(transport)
  const bad_cookie = COOKIE.slice()
  bad_cookie[0] ^= 0xff
  const denied = await authenticate(service, denied_peer, { cookie: bad_cookie, expect_denied: true })
  assert.deepEqual(denied.auth_frames, [])
  await service.tick()
  assert.equal(service.connections.length, 2)

  const old_peer = make_peer(transport)
  old_peer.send(encode_auth_request({ tag: 7, cookie: COOKIE, version: 7 }))
  await service.tick()
  const old_frames = old_peer.receive()
  expect_error(old_frames, 7, ERROR_VERSION)
  await service.stop()
})

test('early memfd registration before client name is accepted and recorded', async () => {
  const { service, transport } = await setup()
  const peer = make_peer(transport)
  peer.send(encode_auth_request({
    tag: 1, cookie: COOKIE, version: 35, shm: true, memfd: true,
  }))
  await service.tick()
  peer.receive()
  const register = create_writer()
  register.u32(COMMAND_REGISTER_MEMFD_SHMID)
  register.u32(INVALID_INDEX)
  register.u32(5)
  peer.send(register.bytes(), [77])
  await service.tick()
  assert.equal(peer.receive().length, 0)
  assert.equal(service.connections.length, 1)
  const session = service.connections[0].session
  assert.deepEqual(session.client_shm.get(5).fds, [77])
  peer.send(encode_client_name({
    tag: 2, version: 35, proplist: new Map([['application.name', 'paplay']]),
  }))
  await service.tick()
  const name_reply = reply_of(peer.receive(), 2)
  assert.equal(u32(name_reply.reader), 0)
  assert.equal(plist_get_string(service.state.clients.get(0).proplist, 'application.name'), 'paplay')
  await service.stop()
})

test('server info, stat, client naming and client info/list', async () => {
  const { service, transport } = await setup()
  const first = make_peer(transport)
  await authenticate(service, first, { name: 'paplay' })
  const info = reply_of(await call(service, first, COMMAND_GET_SERVER_INFO, 10), 10)
  assert.equal(str(info.reader), 'dominux')
  assert.equal(str(info.reader), VERSION)
  assert.equal(str(info.reader), 'tester')
  assert.equal(str(info.reader), 'audio-host')
  assert.deepEqual(sample_spec(info.reader), { format: SAMPLE_S16LE, channels: 2, rate: 48000 })
  assert.equal(str(info.reader), 'alsa_output.dummy.analog-stereo')
  assert.equal(str(info.reader), 'alsa_input.dummy.analog-stereo')
  assert.equal(u32(info.reader), SERVER_COOKIE)
  assert.deepEqual(channel_map(info.reader), {
    channels: 2,
    positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT],
  })
  assert.ok(info.reader.eof())

  const stat = reply_of(await call(service, first, COMMAND_STAT, 11), 11)
  assert.equal(u32(stat.reader), 0)
  assert.equal(u32(stat.reader), 0)
  assert.equal(u32(stat.reader), 0)
  assert.equal(u32(stat.reader), 0)
  assert.equal(u32(stat.reader), 0)
  assert.ok(stat.reader.eof())

  const renamed = reply_of(await call(service, first, COMMAND_SET_CLIENT_NAME, 12, (writer) => {
    set_client_name(writer, 'mpv')
  }), 12)
  assert.equal(u32(renamed.reader), 0)
  assert.ok(renamed.reader.eof())

  const client_info = reply_of(await call(service, first, COMMAND_GET_CLIENT_INFO, 13, (writer) => {
    writer.u32(0)
  }), 13)
  const client = decode_client(client_info.reader)
  assert.equal(client.index, 0)
  assert.equal(client.name, 'mpv')
  assert.equal(client.module, 0)
  assert.equal(client.driver, 'protocol-native.c')
  assert.equal(plist_get_string(client.proplist, 'application.name'), 'mpv')
  assert.ok(client_info.reader.eof())

  const second = make_peer(transport)
  await authenticate(service, second, { name: 'firefox' })
  const list_reply = reply_of(await call(service, first, COMMAND_GET_CLIENT_INFO_LIST, 14), 14)
  const clients = []
  while (!list_reply.reader.eof()) clients.push(decode_client(list_reply.reader))
  assert.deepEqual(clients.map((entry) => entry.name), ['mpv', 'firefox'])
  assert.deepEqual(clients.map((entry) => entry.index), [0, 1])
  await service.stop()
})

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

  const by_index = reply_of(await call(service, peer, COMMAND_GET_SINK_INFO, 22, (writer) => {
    writer.u32(0)
    writer.string(null)
  }), 22)
  assert.equal(decode_endpoint(by_index.reader).name, sink.name)
  assert.ok(by_index.reader.eof())

  const by_name = reply_of(await call(service, peer, COMMAND_GET_SINK_INFO, 23, (writer) => {
    writer.u32(INVALID_INDEX)
    writer.string(sink.name)
  }), 23)
  assert.equal(decode_endpoint(by_name.reader).index, 0)
  assert.ok(by_name.reader.eof())

  const default_sink_info = reply_of(await call(service, peer, COMMAND_GET_SINK_INFO, 24, (writer) => {
    writer.u32(INVALID_INDEX)
    writer.string(null)
  }), 24)
  assert.equal(decode_endpoint(default_sink_info.reader).index, 0)
  expect_error(await call(service, peer, COMMAND_GET_SINK_INFO, 25, (writer) => {
    writer.u32(INVALID_INDEX)
    writer.string('ghost')
  }), 25, ERROR_NOENTITY)
  expect_error(await call(service, peer, COMMAND_GET_SOURCE_INFO, 26, (writer) => {
    writer.u32(99)
    writer.string(null)
  }), 26, ERROR_NOENTITY)

  const source_info = reply_of(await call(service, peer, COMMAND_GET_SOURCE_INFO, 27, (writer) => {
    writer.u32(1)
    writer.string(null)
  }), 27)
  const monitor = decode_endpoint(source_info.reader)
  assert.equal(monitor.index, 1)
  assert.equal(monitor.monitor_index, 0)
  assert.ok(source_info.reader.eof())

  const lookup_sink = reply_of(await call(service, peer, COMMAND_LOOKUP_SINK, 28, (writer) => {
    writer.string(sink.name)
  }), 28)
  assert.equal(u32(lookup_sink.reader), 0)
  expect_error(await call(service, peer, COMMAND_LOOKUP_SINK, 29, (writer) => {
    writer.string('ghost')
  }), 29, ERROR_NOENTITY)
  const lookup_source = reply_of(await call(service, peer, COMMAND_LOOKUP_SOURCE, 30, (writer) => {
    writer.string(sources[1].name)
  }), 30)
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

  expect_error(await call(service, peer, COMMAND_SET_DEFAULT_SINK, 37, (writer) => {
    writer.string('ghost')
  }), 37, ERROR_NOENTITY)
  const default_set = reply_of(await call(service, peer, COMMAND_SET_DEFAULT_SINK, 38, (writer) => {
    writer.string(sink.name)
  }), 38)
  assert.ok(default_set.reader.eof())
  assert.equal((await engine.snapshot()).sink, sink.name)
  const server_after = reply_of(await call(service, peer, COMMAND_GET_SERVER_INFO, 39), 39)
  const fields = [str(server_after.reader), str(server_after.reader), str(server_after.reader), str(server_after.reader)]
  assert.equal(fields.length, 4)
  assert.deepEqual(sample_spec(server_after.reader), { format: SAMPLE_S16LE, channels: 2, rate: 48000 })
  assert.equal(str(server_after.reader), sink.name)
  assert.equal(str(server_after.reader), 'alsa_input.dummy.analog-stereo')
  const default_source = reply_of(await call(service, peer, COMMAND_SET_DEFAULT_SOURCE, 40, (writer) => {
    writer.string(sources[0].name)
  }), 40)
  assert.ok(default_source.reader.eof())
  assert.equal(service.state.server.default_source, sources[0].name)
  const none = reply_of(await call(service, peer, COMMAND_SET_DEFAULT_SINK, 41, (writer) => {
    writer.string('@NONE@')
  }), 41)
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
  const info = reply_of(await call(service, peer, COMMAND_GET_MODULE_INFO, 51, (writer) => {
    writer.u32(0)
  }), 51)
  assert.equal(u32(info.reader), 0)
  assert.equal(str(info.reader), 'module-native-protocol-unix')
  expect_error(await call(service, peer, COMMAND_GET_MODULE_INFO, 52, (writer) => {
    writer.u32(9)
  }), 52, ERROR_NOENTITY)
  const loaded = reply_of(await call(service, peer, COMMAND_LOAD_MODULE, 53, (writer) => {
    writer.string('module-null-sink')
    writer.string('sink_name=test-null')
  }), 53)
  assert.equal(u32(loaded.reader), 1)
  assert.ok(loaded.reader.eof())
  assert.ok(service.state.sinks.has([...service.state.sinks.values()]
    .find((entry) => entry.name === 'test-null').index))
  expect_error(await call(service, peer, COMMAND_LOAD_MODULE, 54, (writer) => {
    writer.string('module-combine-sink')
    writer.string('')
  }), 54, ERROR_NOTSUPPORTED)
  const cards = reply_of(await call(service, peer, COMMAND_GET_CARD_INFO_LIST, 55), 55)
  assert.equal(u32(cards.reader), 0)
  assert.equal(str(cards.reader), 'alsa_card.dummy')
  expect_error(await call(service, peer, COMMAND_GET_CARD_INFO, 56, (writer) => {
    writer.u32(INVALID_INDEX)
    writer.string(null)
  }), 56, ERROR_INVALID)
  expect_error(await call(service, peer, COMMAND_GET_CARD_INFO, 57, (writer) => {
    writer.u32(9)
    writer.string(null)
  }), 57, ERROR_NOENTITY)
  await service.stop()
})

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
  assert.ok(new_client_events.some((entry) =>
    entry.event === (SUBSCRIPTION_EVENT_CLIENT | 0x00) && entry.index === 1))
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
  assert.deepEqual(sink_events, [{ tag: INVALID_INDEX, event: SUBSCRIPTION_EVENT_SINK | SUBSCRIPTION_EVENT_CHANGE, index: 0 }])
  const sink_only_events = subscribe_events(sink_only.receive())
  assert.deepEqual(sink_only_events, sink_events)
  await call(service, actor, COMMAND_SET_DEFAULT_SINK, 63, (writer) => {
    writer.string('alsa_output.dummy.analog-stereo')
  })
  const server_events = subscribe_events(subscriber.receive())
  assert.ok(server_events.some((entry) =>
    entry.event === (SUBSCRIPTION_EVENT_SERVER | SUBSCRIPTION_EVENT_CHANGE) && entry.index === 0))
  assert.deepEqual(subscribe_events(sink_only.receive()), [])
  await call(service, actor, COMMAND_SET_CLIENT_NAME, 64, (writer) => {
    set_client_name(writer, 'renamed')
  })
  const client_events = subscribe_events(subscriber.receive())
  assert.ok(client_events.some((entry) =>
    entry.event === (SUBSCRIPTION_EVENT_CLIENT | SUBSCRIPTION_EVENT_CHANGE) && entry.index === 2))
  expect_error(await call(service, subscriber, COMMAND_SUBSCRIBE, 65, (writer) => {
    writer.u32(0x10000)
  }), 65, ERROR_INVALID)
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
