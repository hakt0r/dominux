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
