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

export const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
export const UID = 1000
export const SERVER_COOKIE = 0x11223344

export const u32 = (reader) => {
  const result = reader.read_u32()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const u8 = (reader) => {
  const result = reader.read_u8()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const bool = (reader) => {
  const result = reader.read_boolean()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const str = (reader) => {
  const result = reader.read_string()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const usec = (reader) => {
  const result = reader.read_usec()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const volume_value = (reader) => {
  const result = reader.read_volume()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const sample_spec = (reader) => {
  const result = reader.read_sample_spec()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const channel_map = (reader) => {
  const result = reader.read_channel_map()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const cvolume = (reader) => {
  const result = reader.read_cvolume()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const proplist = (reader) => {
  const result = reader.read_proplist()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const format_info = (reader) => {
  const result = reader.read_format_info()
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const set_client_name = (writer, name) => {
  writer.proplist(new Map([['application.name', name]]))
}

export const setup = async (options = {}) => {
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

export const make_peer = (transport, listener = 'pulse', options = {}) => {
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

export const open_packet = (frame) => {
  assert.equal(frame.kind, 'packet')
  const reader = tag_reader(frame.payload)
  const command = u32(reader)
  const tag = u32(reader)
  return { command, tag, reader }
}

export const call = async (service, peer, command, tag, build = () => {}, options = {}) => {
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

export const reply_of = (frames, tag) => {
  const frame = frames.find((entry) => {
    if (entry.kind !== 'packet') return false
    const opened = open_packet(entry)
    return opened.command === COMMAND_REPLY && opened.tag === tag
  })
  assert.ok(frame !== undefined, `missing reply tag ${tag}`)
  return open_packet(frame)
}

export const expect_error = (frames, tag, code) => {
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

export const authenticate = async (service, peer, options = {}) => {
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
  peer.send(encode_client_name(version >= 13 ? { tag: 2, version, proplist: props } : { tag: 2, version, name }))
  await service.tick()
  const frames = peer.receive()
  const name_reply = reply_of(frames, 2)
  let client_index = null
  if (version >= 13) client_index = u32(name_reply.reader)
  assert.ok(name_reply.reader.eof())
  return { packed, frames, client_index }
}

export const decode_client = (reader, version = 35) => {
  const index = u32(reader)
  const name = str(reader)
  const module = u32(reader)
  const driver = str(reader)
  const props = version >= 13 ? proplist(reader) : null
  return { index, name, module, driver, proplist: props }
}

export const decode_endpoint = (reader) => {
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

export const subscribe_events = (frames) =>
  frames
    .filter((frame) => frame.kind === 'packet')
    .map((frame) => {
      const reader = tag_reader(frame.payload)
      const command = u32(reader)
      if (command !== COMMAND_SUBSCRIBE_EVENT) return null
      const tag = u32(reader)
      return { tag, event: u32(reader), index: u32(reader) }
    })
    .filter((entry) => entry !== null)
