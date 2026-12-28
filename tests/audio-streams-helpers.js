import { assert, test } from 'test:runner'
import { create_fake_engine, DEFAULT_SINK } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  COMMAND_CORK_PLAYBACK_STREAM,
  COMMAND_CORK_RECORD_STREAM,
  COMMAND_CREATE_PLAYBACK_STREAM,
  COMMAND_CREATE_RECORD_STREAM,
  COMMAND_DELETE_PLAYBACK_STREAM,
  COMMAND_DELETE_RECORD_STREAM,
  COMMAND_DRAIN_PLAYBACK_STREAM,
  COMMAND_FLUSH_PLAYBACK_STREAM,
  COMMAND_FLUSH_RECORD_STREAM,
  COMMAND_GET_PLAYBACK_LATENCY,
  COMMAND_GET_RECORD_LATENCY,
  COMMAND_GET_SINK_INPUT_INFO,
  COMMAND_GET_SINK_INPUT_INFO_LIST,
  COMMAND_GET_SOURCE_OUTPUT_INFO,
  COMMAND_GET_SOURCE_OUTPUT_INFO_LIST,
  COMMAND_MOVE_SINK_INPUT,
  COMMAND_OVERFLOW,
  COMMAND_REGISTER_MEMFD_SHMID,
  COMMAND_REPLY,
  COMMAND_REQUEST,
  COMMAND_SET_PLAYBACK_STREAM_BUFFER_ATTR,
  COMMAND_SET_PLAYBACK_STREAM_NAME,
  COMMAND_SET_SINK_INPUT_MUTE,
  COMMAND_SET_SINK_INPUT_VOLUME,
  COMMAND_STARTED,
  COMMAND_TRIGGER_PLAYBACK_STREAM,
  COMMAND_UNDERFLOW,
  ENCODING_PCM,
  ERROR_INVALID,
  ERROR_NOENTITY,
  FRAME_FLAG_SHMDATA,
  FRAME_FLAG_SHMDATA_MEMFD_BLOCK,
  INVALID_INDEX,
  SAMPLE_S16LE,
  SAMPLE_U8,
  VOLUME_NORM,
} from '../src/audio/pulse/constants.js'
import { encode_auth_request, encode_client_name } from '../src/audio/pulse/auth.js'
import { create_reader as stream_reader, encode_frame, packet_frame } from '../src/audio/pulse/pstream.js'
import { create_reader as tag_reader, create_writer } from '../src/audio/pulse/tagstruct.js'
import { plist_get_string } from '../src/audio/pulse/proplist.js'
import { decode_shm_info, encode_shm_info, is_shm_frame, shm_flags } from '../src/audio/pulse/shm.js'

export const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
export const UID = 1000
export const MAX_U32 = 0xffffffff
export const LATENCY_NORMAL = 21333
export const PERIOD_FRAMES = 1024
export const FRAME_BYTES = 4
export const MINREQ = PERIOD_FRAMES * FRAME_BYTES
export const TLENGTH = MINREQ * 3
export const PREBUF = TLENGTH
export const MAXLENGTH = TLENGTH * 4
export const FRAGSIZE = MINREQ
export const RECORD_MAXLENGTH = FRAGSIZE * 4
export const STEREO = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
export const SPEC = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
export const NORM_VOLUME = { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] }

export const take = (result) => {
  assert.ok(result.ok, result.error?.message)
  return result.value
}
export const u32 = (reader) => take(reader.read_u32())
export const u8 = (reader) => take(reader.read_u8())
export const bool = (reader) => take(reader.read_boolean())
export const str = (reader) => take(reader.read_string())
export const usec = (reader) => take(reader.read_usec())
export const s64 = (reader) => take(reader.read_s64())
export const u64 = (reader) => take(reader.read_u64())
export const timeval = (reader) => take(reader.read_timeval())
export const sample_spec = (reader) => take(reader.read_sample_spec())
export const channel_map = (reader) => take(reader.read_channel_map())
export const cvolume = (reader) => take(reader.read_cvolume())
export const proplist = (reader) => take(reader.read_proplist())
export const format_info = (reader) => take(reader.read_format_info())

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
  const send_payload = (payload, fds = []) => {
    const framed = encode_frame(packet_frame(payload))
    assert.ok(!(framed instanceof Error), framed?.message)
    const failure = transport.client_write(conn, framed, fds)
    assert.equal(failure, null, failure?.message)
  }
  const send_audio = (channel, payload, flags = 0, offset = 0) => {
    const framed = encode_frame({ channel, offset, flags, payload })
    assert.ok(!(framed instanceof Error), framed?.message)
    const failure = transport.client_write(conn, framed)
    assert.equal(failure, null, failure?.message)
  }
  return { conn, receive, send_payload, send_audio }
}

export const open_packet = (frame) => {
  assert.equal(frame.kind, 'packet')
  const reader = tag_reader(frame.payload)
  const command = u32(reader)
  const tag = u32(reader)
  return { command, tag, reader }
}

export const call = async (service, peer, command, tag, build = () => {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(tag)
  build(writer)
  const payload = writer.bytes()
  assert.ok(!(payload instanceof Error), payload?.message)
  peer.send_payload(payload)
  await service.tick()
  return peer.receive()
}

export const packets = (frames) =>
  frames
    .filter((frame) => frame.kind === 'packet')
    .map((frame) => open_packet(frame))

export const reply_of = (frames, tag) => {
  const found = packets(frames).find((entry) => entry.command === COMMAND_REPLY && entry.tag === tag)
  assert.ok(found !== undefined, `missing reply tag ${tag}`)
  return found
}

export const expect_error = (frames, tag, code) => {
  const found = packets(frames).find((entry) => entry.command === 0 && entry.tag === tag)
  assert.ok(found !== undefined, `missing error reply tag ${tag}`)
  assert.equal(u32(found.reader), code)
  assert.ok(found.reader.eof())
}

export const expect_ack = (frames, tag) => {
  const found = reply_of(frames, tag)
  assert.ok(found.reader.eof(), `ack tag ${tag} has trailing bytes`)
  return found
}

export const authenticate = async (service, peer, options = {}) => {
  const version = options.version ?? 35
  peer.send_payload(encode_auth_request({
    tag: 1,
    cookie: COOKIE,
    version,
    shm: options.shm === true,
    memfd: options.memfd === true,
  }))
  await service.tick()
  const auth_frames = peer.receive()
  assert.equal(auth_frames.length, 1)
  const reply = open_packet(auth_frames[0])
  assert.equal(reply.command, COMMAND_REPLY)
  assert.equal(reply.tag, 1)
  const packed = u32(reply.reader)
  assert.ok(reply.reader.eof())
  peer.send_payload(encode_client_name({
    tag: 2,
    version,
    proplist: new Map([['application.name', options.name ?? 'paplay']]),
  }))
  await service.tick()
  const frames = peer.receive()
  const named = reply_of(frames, 2)
  const client_index = u32(named.reader)
  assert.ok(named.reader.eof())
  return { packed, frames, client_index }
}

export const build_playback = (writer, options = {}) => {
  const spec = options.spec ?? SPEC
  const map = options.map ?? { channels: spec.channels, positions: STEREO.positions.slice(0, spec.channels) }
  writer.sample_spec(spec)
  writer.channel_map(map)
  writer.u32(options.sink_index ?? INVALID_INDEX)
  writer.string(options.sink_name ?? null)
  writer.u32(MAX_U32)
  writer.boolean(options.corked === true)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(0)
  writer.cvolume(options.volume ?? NORM_VOLUME)
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.boolean(options.muted === true)
  writer.boolean(false)
  writer.proplist(
    options.proplist ?? new Map([
      ['application.name', 'paplay'],
      ['media.name', options.media ?? 'Test Tone'],
    ]),
  )
  writer.boolean(true)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.u8(0)
}

export const build_record = (writer, options = {}) => {
  const spec = options.spec ?? SPEC
  const map = options.map ?? { channels: spec.channels, positions: STEREO.positions.slice(0, spec.channels) }
  writer.sample_spec(spec)
  writer.channel_map(map)
  writer.u32(INVALID_INDEX)
  writer.string(options.source_name ?? null)
  writer.u32(MAX_U32)
  writer.boolean(options.corked === true)
  writer.u32(MAX_U32)
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.proplist(new Map([['application.name', 'parec'], ['media.name', options.media ?? 'Rec']]))
  writer.u32(INVALID_INDEX)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.u8(0)
  writer.cvolume(options.volume ?? NORM_VOLUME)
  writer.boolean(options.muted === true)
  writer.boolean(true)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
}

export const decode_create_playback = (reader) => {
  const result = {
    stream_index: u32(reader),
    sink_input_index: u32(reader),
    missing: u32(reader),
    maxlength: u32(reader),
    tlength: u32(reader),
    prebuf: u32(reader),
    minreq: u32(reader),
    sample_spec: sample_spec(reader),
    channel_map: channel_map(reader),
    sink_index: u32(reader),
    sink_name: str(reader),
    sink_suspended: bool(reader),
    configured_latency: usec(reader),
    format: format_info(reader),
  }
  return result
}

export const decode_create_record = (reader) => ({
  stream_index: u32(reader),
  source_output_index: u32(reader),
  maxlength: u32(reader),
  fragsize: u32(reader),
  sample_spec: sample_spec(reader),
  channel_map: channel_map(reader),
  source_index: u32(reader),
  source_name: str(reader),
  source_suspended: bool(reader),
  configured_latency: usec(reader),
  format: format_info(reader),
})

export const decode_sink_input = (reader) => ({
  index: u32(reader),
  media_name: str(reader),
  module: u32(reader),
  client: u32(reader),
  sink: u32(reader),
  sample_spec: sample_spec(reader),
  channel_map: channel_map(reader),
  cvolume: cvolume(reader),
  latency: usec(reader),
  sink_latency: usec(reader),
  resample: str(reader),
  driver: str(reader),
  mute: bool(reader),
  proplist: proplist(reader),
  corked: bool(reader),
  has_volume: bool(reader),
  volume_writable: bool(reader),
  format: format_info(reader),
})

export const decode_source_output = (reader) => ({
  index: u32(reader),
  media_name: str(reader),
  module: u32(reader),
  client: u32(reader),
  source: u32(reader),
  sample_spec: sample_spec(reader),
  channel_map: channel_map(reader),
  latency: usec(reader),
  source_latency: usec(reader),
  resample: str(reader),
  driver: str(reader),
  proplist: proplist(reader),
  corked: bool(reader),
  cvolume: cvolume(reader),
  mute: bool(reader),
  has_volume: bool(reader),
  volume_writable: bool(reader),
  format: format_info(reader),
})

export const decode_playback_latency = (reader) => ({
  latency: usec(reader),
  sink_latency: usec(reader),
  playing: bool(reader),
  tv: timeval(reader),
  now: timeval(reader),
  write_index: s64(reader),
  read_index: s64(reader),
  underrun_for: u64(reader),
  playing_for: u64(reader),
})

export const decode_record_latency = (reader) => ({
  monitor_latency: usec(reader),
  source_latency: usec(reader),
  running: bool(reader),
  tv: timeval(reader),
  now: timeval(reader),
  write_index: s64(reader),
  read_index: s64(reader),
})

export const event_frames = (frames, command) => packets(frames).filter((entry) => entry.command === command)
