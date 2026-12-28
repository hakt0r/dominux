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
test('stream creation validates formats/maps and supports targeting, moving and controls', async () => {
  const second = { ...DEFAULT_SINK, id: 1, name: 'alsa_output.second', description: 'Second Output' }
  const engine = create_fake_engine({ sinks: [DEFAULT_SINK, second] })
  const { service, transport } = await setup({ engine })
  const peer = make_peer(transport)
  await authenticate(service, peer)

  expect_error(
    await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 120, (writer) => {
      build_playback(writer, { spec: { format: SAMPLE_U8, channels: 2, rate: 48000 } })
    }),
    120,
    ERROR_INVALID,
  )
  expect_error(
    await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 121, (writer) => {
      build_playback(writer, { map: { channels: 2, positions: [1, 1] } })
    }),
    121,
    ERROR_INVALID,
  )
  expect_error(
    await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 122, (writer) => {
      build_playback(writer, { volume: { channels: 1, values: [VOLUME_NORM] } })
    }),
    122,
    ERROR_INVALID,
  )
  expect_error(
    await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 123, (writer) => {
      build_playback(writer, { sink_name: 'ghost' })
    }),
    123,
    ERROR_NOENTITY,
  )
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

  expect_error(
    await call(service, peer, COMMAND_MOVE_SINK_INPUT, 125, (writer) => {
      writer.u32(0)
      writer.u32(0)
      writer.string('alsa_output.dummy.analog-stereo')
    }),
    125,
    ERROR_INVALID,
  )
  expect_error(
    await call(service, peer, COMMAND_MOVE_SINK_INPUT, 126, (writer) => {
      writer.u32(0)
      writer.u32(INVALID_INDEX)
      writer.string(null)
    }),
    126,
    ERROR_INVALID,
  )
  expect_error(
    await call(service, peer, COMMAND_MOVE_SINK_INPUT, 127, (writer) => {
      writer.u32(0)
      writer.u32(INVALID_INDEX)
      writer.string('ghost')
    }),
    127,
    ERROR_NOENTITY,
  )
  expect_error(
    await call(service, peer, COMMAND_MOVE_SINK_INPUT, 128, (writer) => {
      writer.u32(99)
      writer.u32(0)
      writer.string(null)
    }),
    128,
    ERROR_NOENTITY,
  )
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

  const info = decode_sink_input(
    reply_of(
      await call(service, peer, COMMAND_GET_SINK_INPUT_INFO, 134, (writer) => {
        writer.u32(0)
      }),
      134,
    ).reader,
  )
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

  expect_error(
    await call(service, peer, COMMAND_CREATE_RECORD_STREAM, 200, (writer) => {
      build_record(writer, { source_name: 'ghost' })
    }),
    200,
    ERROR_NOENTITY,
  )
  expect_error(
    await call(service, peer, COMMAND_CREATE_RECORD_STREAM, 201, (writer) => {
      build_record(writer, { spec: { format: SAMPLE_S16LE, channels: 2, rate: 4000 } })
    }),
    201,
    ERROR_INVALID,
  )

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

  const info = decode_source_output(
    reply_of(
      await call(service, peer, COMMAND_GET_SOURCE_OUTPUT_INFO, 203, (writer) => {
        writer.u32(0)
      }),
      203,
    ).reader,
  )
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
    frame.kind === 'packet' && open_packet(frame).command === COMMAND_REGISTER_MEMFD_SHMID
  )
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
