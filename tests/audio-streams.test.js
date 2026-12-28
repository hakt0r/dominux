// audio streams — playback/record lifecycle, events, latency, memfd and socket fallback.

import { test, assert } from 'test:runner'
import { DEFAULT_SINK, create_fake_engine } from '../src/audio/engine.js'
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
import { encode_shm_info, decode_shm_info, is_shm_frame, shm_flags } from '../src/audio/pulse/shm.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const MAX_U32 = 0xffffffff
const LATENCY_NORMAL = 21333
const PERIOD_FRAMES = 1024
const FRAME_BYTES = 4
const MINREQ = PERIOD_FRAMES * FRAME_BYTES
const TLENGTH = MINREQ * 3
const PREBUF = TLENGTH
const MAXLENGTH = TLENGTH * 4
const FRAGSIZE = MINREQ
const RECORD_MAXLENGTH = FRAGSIZE * 4
const STEREO = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
const SPEC = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
const NORM_VOLUME = { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] }

const take = (result) => {
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const u32 = (reader) => take(reader.read_u32())
const u8 = (reader) => take(reader.read_u8())
const bool = (reader) => take(reader.read_boolean())
const str = (reader) => take(reader.read_string())
const usec = (reader) => take(reader.read_usec())
const s64 = (reader) => take(reader.read_s64())
const u64 = (reader) => take(reader.read_u64())
const timeval = (reader) => take(reader.read_timeval())
const sample_spec = (reader) => take(reader.read_sample_spec())
const channel_map = (reader) => take(reader.read_channel_map())
const cvolume = (reader) => take(reader.read_cvolume())
const proplist = (reader) => take(reader.read_proplist())
const format_info = (reader) => take(reader.read_format_info())

const setup = async (options = {}) => {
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

const make_peer = (transport) => {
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

const open_packet = (frame) => {
  assert.equal(frame.kind, 'packet')
  const reader = tag_reader(frame.payload)
  const command = u32(reader)
  const tag = u32(reader)
  return { command, tag, reader }
}

const call = async (service, peer, command, tag, build = () => {}) => {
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

const packets = (frames) => frames
  .filter((frame) => frame.kind === 'packet')
  .map((frame) => open_packet(frame))

const reply_of = (frames, tag) => {
  const found = packets(frames).find((entry) => entry.command === COMMAND_REPLY && entry.tag === tag)
  assert.ok(found !== undefined, `missing reply tag ${tag}`)
  return found
}

const expect_error = (frames, tag, code) => {
  const found = packets(frames).find((entry) => entry.command === 0 && entry.tag === tag)
  assert.ok(found !== undefined, `missing error reply tag ${tag}`)
  assert.equal(u32(found.reader), code)
  assert.ok(found.reader.eof())
}

const expect_ack = (frames, tag) => {
  const found = reply_of(frames, tag)
  assert.ok(found.reader.eof(), `ack tag ${tag} has trailing bytes`)
  return found
}

const authenticate = async (service, peer, options = {}) => {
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

const build_playback = (writer, options = {}) => {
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
  writer.proplist(options.proplist ?? new Map([
    ['application.name', 'paplay'],
    ['media.name', options.media ?? 'Test Tone'],
  ]))
  writer.boolean(true)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.u8(0)
}

const build_record = (writer, options = {}) => {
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

const decode_create_playback = (reader) => {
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

const decode_create_record = (reader) => ({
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

const decode_sink_input = (reader) => ({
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

const decode_source_output = (reader) => ({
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

const decode_playback_latency = (reader) => ({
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

const decode_record_latency = (reader) => ({
  monitor_latency: usec(reader),
  source_latency: usec(reader),
  running: bool(reader),
  tv: timeval(reader),
  now: timeval(reader),
  write_index: s64(reader),
  read_index: s64(reader),
})

const event_frames = (frames, command) => packets(frames).filter((entry) => entry.command === command)

test('playback stream create, push, start, underrun, latency, cork, flush, trigger, drain, delete', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer)

  const create_frames = await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 100, (writer) => {
    build_playback(writer)
  })
  const made = decode_create_playback(reply_of(create_frames, 100).reader)
  assert.equal(made.stream_index, 0)
  assert.equal(made.sink_input_index, 0)
  assert.equal(made.missing, TLENGTH)
  assert.equal(made.maxlength, MAXLENGTH)
  assert.equal(made.tlength, TLENGTH)
  assert.equal(made.prebuf, PREBUF)
  assert.equal(made.minreq, MINREQ)
  assert.deepEqual(made.sample_spec, SPEC)
  assert.deepEqual(made.channel_map, STEREO)
  assert.equal(made.sink_index, 0)
  assert.equal(made.sink_name, 'alsa_output.dummy.analog-stereo')
  assert.equal(made.sink_suspended, false)
  assert.equal(made.configured_latency, LATENCY_NORMAL)
  assert.equal(made.format.encoding, ENCODING_PCM)
  assert.equal(event_frames(create_frames, COMMAND_REQUEST).length, 0)

  peer.send_audio(0, new Uint8Array(TLENGTH))
  await service.tick()
  const started_frames = peer.receive()
  const started = event_frames(started_frames, COMMAND_STARTED)
  assert.equal(started.length, 1)
  assert.equal(started[0].tag, INVALID_INDEX)
  assert.equal(u32(started[0].reader), 0)
  assert.equal(engine.streams()[0].queued_bytes, TLENGTH)
  assert.equal(service.state.sink_inputs.get(0).started, true)

  const info = decode_sink_input(reply_of(await call(service, peer, COMMAND_GET_SINK_INPUT_INFO_LIST, 101), 101).reader)
  assert.equal(info.index, 0)
  assert.equal(info.media_name, 'Test Tone')
  assert.equal(info.client, 0)
  assert.equal(info.sink, 0)
  assert.deepEqual(info.sample_spec, SPEC)
  assert.deepEqual(info.cvolume, NORM_VOLUME)
  assert.equal(info.mute, false)
  assert.equal(info.corked, false)
  assert.equal(info.has_volume, true)
  assert.equal(info.volume_writable, true)
  assert.equal(info.latency, LATENCY_NORMAL)
  assert.equal(info.sink_latency, LATENCY_NORMAL)
  assert.equal(info.format.encoding, ENCODING_PCM)

  const latency = decode_playback_latency(reply_of(await call(service, peer, COMMAND_GET_PLAYBACK_LATENCY, 102, (writer) => {
    writer.u32(0)
    writer.timeval({ sec: 1, usec: 2 })
  }), 102).reader)
  assert.equal(latency.latency, LATENCY_NORMAL + Math.round((TLENGTH / FRAME_BYTES * 1_000_000) / 48000))
  assert.equal(latency.sink_latency, LATENCY_NORMAL)
  assert.equal(latency.playing, true)
  assert.deepEqual(latency.tv, { sec: 1, usec: 2 })
  assert.ok(latency.now.sec > 0)
  assert.equal(latency.write_index, TLENGTH)
  assert.equal(latency.read_index, 0)

  const advanced = engine.advance(100, PERIOD_FRAMES * 3 + 1)
  assert.equal(advanced.underrun, true)
  await service.tick()
  const underrun_frames = peer.receive()
  const underflow = event_frames(underrun_frames, COMMAND_UNDERFLOW)
  const retry = event_frames(underrun_frames, COMMAND_REQUEST)
  assert.equal(underflow.length, 1)
  assert.equal(u32(underflow[0].reader), 0)
  assert.equal(s64(underflow[0].reader), TLENGTH)
  assert.equal(retry.length, 1)
  assert.equal(u32(retry[0].reader), 0)
  assert.equal(u32(retry[0].reader), TLENGTH)
  assert.equal(service.state.sink_inputs.get(0).started, false)

  const after_latency = decode_playback_latency(reply_of(await call(service, peer, COMMAND_GET_PLAYBACK_LATENCY, 103, (writer) => {
    writer.u32(0)
    writer.timeval({ sec: 0, usec: 0 })
  }), 103).reader)
  assert.equal(after_latency.latency, LATENCY_NORMAL)
  assert.equal(after_latency.playing, false)
  assert.equal(after_latency.read_index, PERIOD_FRAMES * 3)

  peer.send_audio(0, new Uint8Array(TLENGTH))
  await service.tick()
  assert.equal(event_frames(peer.receive(), COMMAND_STARTED).length, 1)

  const corked = await call(service, peer, COMMAND_CORK_PLAYBACK_STREAM, 104, (writer) => {
    writer.u32(0)
    writer.boolean(true)
  })
  expect_ack(corked, 104)
  assert.equal(engine.streams()[0].corked, true)
  assert.equal(service.state.sink_inputs.get(0).corked, true)
  const uncorked = await call(service, peer, COMMAND_CORK_PLAYBACK_STREAM, 105, (writer) => {
    writer.u32(0)
    writer.boolean(false)
  })
  expect_ack(uncorked, 105)
  assert.equal(event_frames(uncorked, COMMAND_STARTED).length, 1)
  assert.equal(engine.streams()[0].corked, false)

  const flushed = await call(service, peer, COMMAND_FLUSH_PLAYBACK_STREAM, 106, (writer) => {
    writer.u32(0)
  })
  expect_ack(flushed, 106)
  assert.equal(engine.streams()[0].queued_bytes, 0)
  assert.equal(event_frames(flushed, COMMAND_REQUEST).length, 1)
  assert.equal(service.state.sink_inputs.get(0).request_sent, true)

  peer.send_audio(0, new Uint8Array(MINREQ))
  await service.tick()
  assert.deepEqual(peer.receive(), [])
  const triggered = await call(service, peer, COMMAND_TRIGGER_PLAYBACK_STREAM, 107, (writer) => {
    writer.u32(0)
  })
  expect_ack(triggered, 107)
  assert.equal(event_frames(triggered, COMMAND_STARTED).length, 1)
  assert.equal(service.state.sink_inputs.get(0).started, true)

  const draining = await call(service, peer, COMMAND_DRAIN_PLAYBACK_STREAM, 108, (writer) => {
    writer.u32(0)
  })
  assert.equal(packets(draining).length, 0)
  assert.equal(service.state.sink_inputs.get(0).drain_pending, true)
  engine.advance(100, PERIOD_FRAMES)
  await service.tick()
  const drain_ack = peer.receive()
  expect_ack(drain_ack, 108)
  assert.equal(service.state.sink_inputs.get(0).drain_pending, false)

  const deleted = await call(service, peer, COMMAND_DELETE_PLAYBACK_STREAM, 109, (writer) => {
    writer.u32(0)
  })
  expect_ack(deleted, 109)
  assert.equal(service.state.sink_inputs.size, 0)
  assert.ok(engine.stream_flush(100) instanceof Error)
  const empty_list = reply_of(await call(service, peer, COMMAND_GET_SINK_INPUT_INFO_LIST, 110), 110)
  assert.ok(empty_list.reader.eof())
  expect_error(await call(service, peer, COMMAND_GET_SINK_INPUT_INFO, 111, (writer) => {
    writer.u32(0)
  }), 111, ERROR_NOENTITY)
  await service.stop()
})

test('stream creation validates formats/maps and supports targeting, moving and controls', async () => {
  const second = { ...DEFAULT_SINK, id: 1, name: 'alsa_output.second', description: 'Second Output' }
  const engine = create_fake_engine({ sinks: [DEFAULT_SINK, second] })
  const { service, transport } = await setup({ engine })
  const peer = make_peer(transport)
  await authenticate(service, peer)

  expect_error(await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 120, (writer) => {
    build_playback(writer, { spec: { format: SAMPLE_U8, channels: 2, rate: 48000 } })
  }), 120, ERROR_INVALID)
  expect_error(await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 121, (writer) => {
    build_playback(writer, { map: { channels: 2, positions: [1, 1] } })
  }), 121, ERROR_INVALID)
  expect_error(await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 122, (writer) => {
    build_playback(writer, { volume: { channels: 1, values: [VOLUME_NORM] } })
  }), 122, ERROR_INVALID)
  expect_error(await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 123, (writer) => {
    build_playback(writer, { sink_name: 'ghost' })
  }), 123, ERROR_NOENTITY)
  assert.equal(engine.streams().length, 0)
  assert.equal(service.state.sink_inputs.size, 0)

  const create_frames = await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 124, (writer) => {
    build_playback(writer, { sink_name: 'alsa_output.second', corked: true, media: 'Song' })
  })
  const made = decode_create_playback(reply_of(create_frames, 124).reader)
  assert.equal(made.stream_index, 0)
  assert.equal(made.sink_index, 1)
  assert.equal(made.sink_name, 'alsa_output.second')
  assert.equal(engine.streams()[0].target, 'alsa_output.second')
  assert.equal(engine.streams()[0].corked, true)
  assert.equal(engine.streams()[0].media, 'Song')

  expect_error(await call(service, peer, COMMAND_MOVE_SINK_INPUT, 125, (writer) => {
    writer.u32(0)
    writer.u32(0)
    writer.string('alsa_output.dummy.analog-stereo')
  }), 125, ERROR_INVALID)
  expect_error(await call(service, peer, COMMAND_MOVE_SINK_INPUT, 126, (writer) => {
    writer.u32(0)
    writer.u32(INVALID_INDEX)
    writer.string(null)
  }), 126, ERROR_INVALID)
  expect_error(await call(service, peer, COMMAND_MOVE_SINK_INPUT, 127, (writer) => {
    writer.u32(0)
    writer.u32(INVALID_INDEX)
    writer.string('ghost')
  }), 127, ERROR_NOENTITY)
  expect_error(await call(service, peer, COMMAND_MOVE_SINK_INPUT, 128, (writer) => {
    writer.u32(99)
    writer.u32(0)
    writer.string(null)
  }), 128, ERROR_NOENTITY)
  const moved = await call(service, peer, COMMAND_MOVE_SINK_INPUT, 129, (writer) => {
    writer.u32(0)
    writer.u32(INVALID_INDEX)
    writer.string('alsa_output.dummy.analog-stereo')
  })
  expect_ack(moved, 129)
  assert.equal(service.state.sink_inputs.get(0).sink, 0)
  assert.equal(engine.streams()[0].target, 'alsa_output.dummy.analog-stereo')

  const volume = await call(service, peer, COMMAND_SET_SINK_INPUT_VOLUME, 130, (writer) => {
    writer.u32(0)
    writer.cvolume({ channels: 1, values: [0x8000] })
  })
  expect_ack(volume, 130)
  assert.deepEqual(engine.streams()[0].volume, [0.125, 0.125])
  assert.deepEqual(service.state.sink_inputs.get(0).cvolume, { channels: 2, values: [0x8000, 0x8000] })
  const muted = await call(service, peer, COMMAND_SET_SINK_INPUT_MUTE, 131, (writer) => {
    writer.u32(0)
    writer.boolean(true)
  })
  expect_ack(muted, 131)
  assert.equal(engine.streams()[0].mute, true)
  const named = await call(service, peer, COMMAND_SET_PLAYBACK_STREAM_NAME, 132, (writer) => {
    writer.u32(0)
    writer.string('New Name')
  })
  expect_ack(named, 132)
  assert.equal(plist_get_string(service.state.sink_inputs.get(0).proplist, 'media.name'), 'New Name')

  const attr_frames = await call(service, peer, COMMAND_SET_PLAYBACK_STREAM_BUFFER_ATTR, 133, (writer) => {
    writer.u32(0)
    writer.u32(20000)
    writer.u32(10000)
    writer.u32(5000)
    writer.u32(1000)
    writer.boolean(false)
    writer.boolean(false)
  })
  const attr_reply = reply_of(attr_frames, 133)
  assert.equal(u32(attr_reply.reader), 20000)
  assert.equal(u32(attr_reply.reader), 10000)
  assert.equal(u32(attr_reply.reader), 5000)
  assert.equal(u32(attr_reply.reader), 1000)
  assert.equal(usec(attr_reply.reader), LATENCY_NORMAL)
  assert.ok(attr_reply.reader.eof())

  const info = decode_sink_input(reply_of(await call(service, peer, COMMAND_GET_SINK_INPUT_INFO, 134, (writer) => {
    writer.u32(0)
  }), 134).reader)
  assert.equal(info.media_name, 'New Name')
  assert.deepEqual(info.cvolume, { channels: 2, values: [0x8000, 0x8000] })
  assert.equal(info.mute, true)
  await service.stop()
})

test('record stream from monitor source emits memblks, supports cork/flush/latency/delete', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer, { name: 'parec' })
  const monitor = service.state.sources.get(1).name

  expect_error(await call(service, peer, COMMAND_CREATE_RECORD_STREAM, 200, (writer) => {
    build_record(writer, { source_name: 'ghost' })
  }), 200, ERROR_NOENTITY)
  expect_error(await call(service, peer, COMMAND_CREATE_RECORD_STREAM, 201, (writer) => {
    build_record(writer, { spec: { format: SAMPLE_S16LE, channels: 2, rate: 4000 } })
  }), 201, ERROR_INVALID)

  const create_frames = await call(service, peer, COMMAND_CREATE_RECORD_STREAM, 202, (writer) => {
    build_record(writer, { source_name: monitor, media: 'Rec' })
  })
  const made = decode_create_record(reply_of(create_frames, 202).reader)
  assert.equal(made.stream_index, 0)
  assert.equal(made.source_output_index, 0)
  assert.equal(made.maxlength, RECORD_MAXLENGTH)
  assert.equal(made.fragsize, FRAGSIZE)
  assert.deepEqual(made.sample_spec, SPEC)
  assert.deepEqual(made.channel_map, STEREO)
  assert.equal(made.source_index, 1)
  assert.equal(made.source_name, monitor)
  assert.equal(made.source_suspended, false)
  assert.equal(made.configured_latency, LATENCY_NORMAL)
  assert.equal(made.format.encoding, ENCODING_PCM)
  const audio = create_frames.filter((frame) => frame.kind === 'memblock')
  assert.equal(audio.length, 1)
  assert.equal(audio[0].channel, 0)
  assert.equal(audio[0].payload.length, FRAGSIZE)
  assert.equal(engine.streams()[0].direction, 'record')
  assert.equal(engine.streams()[0].target, monitor)

  const info = decode_source_output(reply_of(await call(service, peer, COMMAND_GET_SOURCE_OUTPUT_INFO, 203, (writer) => {
    writer.u32(0)
  }), 203).reader)
  assert.equal(info.index, 0)
  assert.equal(info.media_name, 'Rec')
  assert.equal(info.client, 0)
  assert.equal(info.source, 1)
  assert.deepEqual(info.cvolume, NORM_VOLUME)
  assert.equal(info.mute, false)
  assert.equal(info.corked, false)
  assert.equal(info.has_volume, true)
  assert.equal(info.volume_writable, true)
  const list = reply_of(await call(service, peer, COMMAND_GET_SOURCE_OUTPUT_INFO_LIST, 204), 204)
  assert.equal(decode_source_output(list.reader).index, 0)

  const corked = await call(service, peer, COMMAND_CORK_RECORD_STREAM, 205, (writer) => {
    writer.u32(0)
    writer.boolean(true)
  })
  expect_ack(corked, 205)
  assert.equal(corked.filter((frame) => frame.kind === 'memblock').length, 0)
  assert.equal(engine.streams()[0].corked, true)

  const uncorked = await call(service, peer, COMMAND_CORK_RECORD_STREAM, 206, (writer) => {
    writer.u32(0)
    writer.boolean(false)
  })
  expect_ack(uncorked, 206)
  const uncorked_audio = uncorked.filter((frame) => frame.kind === 'memblock')
  assert.equal(uncorked_audio.length, 1)
  assert.equal(uncorked_audio[0].payload.length, FRAGSIZE)

  const latency_frames = await call(service, peer, COMMAND_GET_RECORD_LATENCY, 207, (writer) => {
    writer.u32(0)
    writer.timeval({ sec: 2, usec: 3 })
  })
  const latency = decode_record_latency(reply_of(latency_frames, 207).reader)
  assert.equal(latency.monitor_latency, 0)
  assert.equal(latency.source_latency, LATENCY_NORMAL)
  assert.equal(latency.running, true)
  assert.deepEqual(latency.tv, { sec: 2, usec: 3 })
  assert.ok(latency.write_index >= FRAGSIZE)

  const flushed = await call(service, peer, COMMAND_FLUSH_RECORD_STREAM, 208, (writer) => {
    writer.u32(0)
  })
  expect_ack(flushed, 208)
  assert.equal(flushed.filter((frame) => frame.kind === 'memblock').length, 1)

  const deleted = await call(service, peer, COMMAND_DELETE_RECORD_STREAM, 209, (writer) => {
    writer.u32(0)
  })
  expect_ack(deleted, 209)
  assert.equal(service.state.source_outputs.size, 0)
  assert.equal(engine.streams().length, 0)
  await service.stop()
})

test('memfd shm control metadata and socket memblock fallback feed playback', async () => {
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
  const handshake = await authenticate(service, peer, { shm: true, memfd: true })
  assert.equal(handshake.packed, 0xc0000023)
  const register = handshake.frames.find((frame) =>
    frame.kind === 'packet' && open_packet(frame).command === COMMAND_REGISTER_MEMFD_SHMID)
  assert.ok(register !== undefined)
  assert.deepEqual(register.fds, [captured[0].fd])
  assert.equal(captured[0].shm_id, 1)

  const create_frames = await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 220, (writer) => {
    build_playback(writer, { media: 'Shm Tone' })
  })
  const made = decode_create_playback(reply_of(create_frames, 220).reader)
  assert.equal(made.stream_index, 0)

  const info = { block_id: 7, shm_id: 1, index: 4, length: 8192 }
  const encoded_info = encode_shm_info(info)
  assert.deepEqual(decode_shm_info(encoded_info), info)
  assert.equal(is_shm_frame({ flags: shm_flags({ memfd: true }) }), true)
  assert.equal(shm_flags({ memfd: true }), (FRAME_FLAG_SHMDATA | FRAME_FLAG_SHMDATA_MEMFD_BLOCK) >>> 0)
  captured[0].buffer.set(new Uint8Array(8192).fill(7), 4)
  peer.send_audio(0, encoded_info, shm_flags({ memfd: true }))
  await service.tick()
  assert.equal(engine.streams()[0].queued_bytes, 8192)
  assert.equal(service.state.sink_inputs.get(0).write_index, 8192)

  peer.send_audio(0, new Uint8Array(MINREQ))
  await service.tick()
  const started = event_frames(peer.receive(), COMMAND_STARTED)
  assert.equal(started.length, 1)
  assert.equal(engine.streams()[0].queued_bytes, 8192 + MINREQ)
  await service.stop()
})

test('playback requests more data incrementally as the engine drains', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer)
  const create_frames = await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 250, (writer) => {
    build_playback(writer)
  })
  reply_of(create_frames, 250)
  assert.equal(event_frames(create_frames, COMMAND_REQUEST).length, 0)
  peer.send_audio(0, new Uint8Array(TLENGTH))
  await service.tick()
  assert.equal(event_frames(peer.receive(), COMMAND_STARTED).length, 1)
  engine.advance(100, PERIOD_FRAMES)
  await service.tick()
  const first = event_frames(peer.receive(), COMMAND_REQUEST)
  assert.equal(first.length, 1)
  assert.equal(u32(first[0].reader), 0)
  assert.equal(u32(first[0].reader), MINREQ)
  peer.send_audio(0, new Uint8Array(MINREQ))
  await service.tick()
  peer.receive()
  engine.advance(100, PERIOD_FRAMES * 2)
  await service.tick()
  const second = event_frames(peer.receive(), COMMAND_REQUEST)
  assert.equal(second.length, 1)
  assert.equal(u32(second[0].reader), 0)
  assert.equal(u32(second[0].reader), MINREQ * 2)
  await service.stop()
})

test('record pump delivers fragments at the sample-rate cadence', async () => {
  let now = 1000
  const { service, transport } = await setup({ service: { now: () => now } })
  const peer = make_peer(transport)
  await authenticate(service, peer, { name: 'parec' })
  const create_frames = await call(service, peer, COMMAND_CREATE_RECORD_STREAM, 260, (writer) => {
    build_record(writer)
  })
  reply_of(create_frames, 260)
  assert.equal(create_frames.filter((frame) => frame.kind === 'memblock').length, 1)
  now += 1
  await service.tick()
  assert.equal(peer.receive().filter((frame) => frame.kind === 'memblock').length, 0)
  now += 100
  await service.tick()
  const frames = peer.receive()
  assert.equal(frames.filter((frame) => frame.kind === 'memblock').length, 1)
  await service.stop()
})

test('overflow events and malformed stream requests stay isolated', async () => {
  const engine = create_fake_engine()
  const { service, transport } = await setup({ engine })
  const peer = make_peer(transport)
  await authenticate(service, peer)
  const create_frames = await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 240, (writer) => {
    build_playback(writer)
  })
  reply_of(create_frames, 240)
  peer.receive()
  peer.send_audio(0, new Uint8Array(MAXLENGTH))
  await service.tick()
  const started_frames = peer.receive()
  assert.equal(event_frames(started_frames, COMMAND_STARTED).length, 1)
  peer.send_audio(0, new Uint8Array(1024))
  await service.tick()
  const overflow_frames = peer.receive()
  const overflow = event_frames(overflow_frames, COMMAND_OVERFLOW)
  assert.equal(overflow.length, 1)
  assert.equal(u32(overflow[0].reader), 0)
  assert.equal(engine.streams()[0].queued_bytes, MAXLENGTH)
  await service.stop()
})
