// audio streams — playback/record lifecycle, events, latency, memfd and socket fallback.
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
import {
  authenticate,
  bool,
  build_playback,
  build_record,
  call,
  channel_map,
  COOKIE,
  cvolume,
  decode_create_playback,
  decode_create_record,
  decode_playback_latency,
  decode_record_latency,
  decode_sink_input,
  decode_source_output,
  event_frames,
  expect_ack,
  expect_error,
  format_info,
  FRAGSIZE,
  FRAME_BYTES,
  LATENCY_NORMAL,
  make_peer,
  MAX_U32,
  MAXLENGTH,
  MINREQ,
  NORM_VOLUME,
  open_packet,
  packets,
  PERIOD_FRAMES,
  PREBUF,
  proplist,
  RECORD_MAXLENGTH,
  reply_of,
  s64,
  sample_spec,
  setup,
  SPEC,
  STEREO,
  str,
  take,
  timeval,
  TLENGTH,
  u32,
  u64,
  u8,
  UID,
  usec,
} from './audio-streams-helpers.js'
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

  const latency = decode_playback_latency(
    reply_of(
      await call(service, peer, COMMAND_GET_PLAYBACK_LATENCY, 102, (writer) => {
        writer.u32(0)
        writer.timeval({ sec: 1, usec: 2 })
      }),
      102,
    ).reader,
  )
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

  const after_latency = decode_playback_latency(
    reply_of(
      await call(service, peer, COMMAND_GET_PLAYBACK_LATENCY, 103, (writer) => {
        writer.u32(0)
        writer.timeval({ sec: 0, usec: 0 })
      }),
      103,
    ).reader,
  )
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
  expect_error(
    await call(service, peer, COMMAND_GET_SINK_INPUT_INFO, 111, (writer) => {
      writer.u32(0)
    }),
    111,
    ERROR_NOENTITY,
  )
  await service.stop()
})
