// audio session — Pulse handshake, server/client info, devices, defaults and subscriptions.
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
import {
  authenticate,
  bool,
  call,
  channel_map,
  COOKIE,
  cvolume,
  decode_client,
  decode_endpoint,
  expect_error,
  format_info,
  make_peer,
  open_packet,
  proplist,
  reply_of,
  sample_spec,
  SERVER_COOKIE,
  set_client_name,
  setup,
  str,
  subscribe_events,
  u32,
  u8,
  UID,
  usec,
  volume_value,
} from './audio-session-helpers.js'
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
    tag: 1,
    cookie: COOKIE,
    version: 35,
    shm: true,
    memfd: true,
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
    tag: 2,
    version: 35,
    proplist: new Map([['application.name', 'paplay']]),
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

  const renamed = reply_of(
    await call(service, first, COMMAND_SET_CLIENT_NAME, 12, (writer) => {
      set_client_name(writer, 'mpv')
    }),
    12,
  )
  assert.equal(u32(renamed.reader), 0)
  assert.ok(renamed.reader.eof())

  const client_info = reply_of(
    await call(service, first, COMMAND_GET_CLIENT_INFO, 13, (writer) => {
      writer.u32(0)
    }),
    13,
  )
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
