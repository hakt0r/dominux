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

export const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
export const UID = 1000
export const MAX_U32 = 0xffffffff
export const STEREO = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
export const SPEC = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
export const NORM_VOLUME = { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] }

export const the_error = (error) => error
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const take = (result) => {
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const u32 = (reader) => take(reader.read_u32())
export const str = (reader) => take(reader.read_string())

export const setup = async (options = {}) => {
  const transport = options.transport ?? create_memory_transport({ peer_uid: UID })
  const engine = options.engine ?? create_fake_engine(options.engine_options ?? {})
  const service = await create_service({
    config: { latency_preset: 'normal', sample_rate: 48000 },
    transport,
    engine,
    cookie: COOKIE,
    uid: UID,
    server_cookie: 0x11223344,
    env: { USER: 'tester', HOSTNAME: 'audio-host' },
    ...(options.service ?? {}),
  })
  assert.ok(!(service instanceof Error), service?.message)
  return { service, transport, engine }
}

export const make_peer = (transport) => {
  const conn = transport.connect('pulse', { peer_uid: UID })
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
  const send_payload = (payload) => {
    const framed = encode_frame(packet_frame(payload))
    assert.ok(!(framed instanceof Error), framed?.message)
    const failure = transport.client_write(conn, framed)
    assert.equal(failure, null, failure?.message)
  }
  return { conn, receive, send_payload }
}

export const open_packet = (frame) => {
  assert.equal(frame.kind, 'packet')
  const reader = tag_reader(frame.payload)
  return { command: u32(reader), tag: u32(reader), reader }
}

export const authenticate = async (service, peer, name = 'paplay') => {
  peer.send_payload(encode_auth_request({ tag: 1, cookie: COOKIE, version: 35 }))
  await service.tick()
  peer.receive()
  peer.send_payload(encode_client_name({ tag: 2, version: 35, proplist: new Map([['application.name', name]]) }))
  await service.tick()
  return peer.receive()
}

export const call = async (service, peer, command, tag, build = () => {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(tag)
  build(writer)
  const payload = writer.bytes()
  peer.send_payload(payload)
  await service.tick()
  return peer.receive()
}

export const build_playback = (writer, media = 'Song') => {
  writer.sample_spec(SPEC)
  writer.channel_map(STEREO)
  writer.u32(INVALID_INDEX)
  writer.string(null)
  writer.u32(MAX_U32)
  writer.boolean(false)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(0)
  writer.cvolume(NORM_VOLUME)
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.proplist(new Map([['application.name', 'Music'], ['media.name', media]]))
  writer.boolean(true)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.u8(0)
}

export const control = async (service, request) => JSON.parse(await service.control_line(JSON.stringify(request)))
