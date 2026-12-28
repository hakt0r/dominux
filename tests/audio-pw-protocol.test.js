// audio pw protocol — fake-session tests for core, registry, objects, metadata and streams.
import { assert, test } from 'test:runner'
import { create_fake_engine } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import { encode_auth_request } from '../src/audio/pulse/auth.js'
import {
  create_reader as pstream_reader,
  encode_frame as pstream_frame,
  packet_frame,
} from '../src/audio/pulse/pstream.js'
import { SAMPLE_FLOAT32LE, SAMPLE_S16LE } from '../src/audio/pulse/constants.js'
import {
  SPA_AUDIO_CHANNEL_FL,
  SPA_AUDIO_CHANNEL_FR,
  SPA_AUDIO_FORMAT_F32_LE,
  SPA_FORMAT_AUDIO_format,
  SPA_PARAM_Props,
  SPA_TYPE_Object,
  SPA_TYPE_OBJECT_Format,
  SPA_TYPE_OBJECT_PropInfo,
} from '../src/audio/pw/constants.js'
import {
  bool_pod,
  dict_pod,
  id_pod,
  int_pod,
  long_pod,
  none_pod,
  parse_pod,
  pod_first_value,
  pod_get_dict,
  pod_prop_value,
  string_pod,
  struct_pod,
} from '../src/audio/pw/pod.js'
import { create_reader, encode_frame } from '../src/audio/pw/wire.js'
import { build_format_pod, build_props_pod } from '../src/audio/pw/spa_format.js'
import { default_metadata_value } from '../src/audio/pw/server.js'
import {
  args_of,
  children,
  COOKIE,
  dict_of,
  global_events,
  hello,
  is_error,
  make_peer,
  PROTOCOL,
  setup,
  UID,
} from './audio-pw-protocol-helpers.js'
test('core hello, sync/done, registry, binds and errors', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  const hello_frames = await hello(service, peer)
  const coreInfo = hello_frames.find((frame) => frame.id === 0 && frame.opcode === 0)
  const infoArgs = args_of(coreInfo)
  assert.equal(infoArgs[0], 0)
  assert.equal(infoArgs[2], 'tester')
  assert.equal(infoArgs[3], 'pw-host')
  assert.equal(infoArgs[4], (await import('../src/version.js')).VERSION)
  assert.equal(infoArgs[5], 'pipewire-0')
  assert.equal(infoArgs[6], 1)
  assert.equal(dict_of(children(coreInfo)[7])['core.name'], 'pipewire-0')
  const bound = hello_frames.find((frame) => frame.id === 0 && frame.opcode === 8)
  assert.ok(bound)
  const boundArgs = children(bound)
  assert.equal(boundArgs[0].value, 1)
  assert.ok(Number.isInteger(boundArgs[1].value))
  const clientInfo = hello_frames.find((frame) => frame.id === 1 && frame.opcode === 0)
  assert.ok(clientInfo)

  peer.send(1, 2, [dict_pod({ 'application.name': 'pw-tester', 'media.role': 'Music' })])
  peer.send(0, 2, [int_pod(0), int_pod(0x40000009)])
  await service.tick()
  const afterUpdate = peer.receive()
  const clientEvent = afterUpdate.find((frame) => frame.id === 1 && frame.opcode === 0)
  const clientProps = dict_of(children(clientEvent)[2])
  assert.equal(clientProps['application.name'], 'pw-tester')
  const done = afterUpdate.find((frame) => frame.id === 0 && frame.opcode === 1)
  assert.deepEqual(args_of(done), [0, 0x40000009])

  peer.send(0, 5, [int_pod(3), int_pod(2)])
  peer.send(0, 2, [int_pod(0), int_pod(0x4000000a)])
  await service.tick()
  const registryFrames = peer.receive()
  const globals = global_events(registryFrames)
  const types = new Set(globals.map((entry) => entry.type))
  assert.ok(types.has(`${PROTOCOL}Core`))
  assert.ok(types.has(`${PROTOCOL}Module`))
  assert.ok(types.has(`${PROTOCOL}Factory`))
  assert.ok(types.has(`${PROTOCOL}Node`))
  assert.ok(types.has(`${PROTOCOL}Port`))
  assert.ok(types.has(`${PROTOCOL}Metadata`))
  assert.ok(types.has(`${PROTOCOL}Client`))
  const moduleNames = globals.filter((entry) => entry.type === `${PROTOCOL}Module`).map((entry) =>
    entry.props['module.name']
  )
  assert.ok(moduleNames.includes('libpipewire-module-protocol-native'))
  assert.ok(moduleNames.includes('libpipewire-module-client-node'))
  assert.ok(moduleNames.includes('libpipewire-module-link-factory'))
  const factoryNames = globals.filter((entry) => entry.type === `${PROTOCOL}Factory`).map((entry) =>
    entry.props['factory.name']
  )
  assert.ok(factoryNames.includes('client-node'))
  assert.ok(factoryNames.includes('link-factory'))
  assert.ok(factoryNames.includes('metadata'))
  const sinkGlobal = globals.find((entry) =>
    entry.type === `${PROTOCOL}Node` && entry.props['media.class'] === 'Audio/Sink'
  )
  const sourceGlobal = globals.find((entry) =>
    entry.type === `${PROTOCOL}Node` && entry.props['media.class'] === 'Audio/Source'
  )
  const metadataGlobal = globals.find((entry) => entry.type === `${PROTOCOL}Metadata`)
  const moduleGlobal = globals.find((entry) => entry.type === `${PROTOCOL}Module`)
  const factoryGlobal = globals.find((entry) => entry.type === `${PROTOCOL}Factory`)
  assert.ok(sinkGlobal && sourceGlobal && metadataGlobal && moduleGlobal && factoryGlobal)

  peer.send(2, 1, [int_pod(metadataGlobal.id), string_pod(`${PROTOCOL}Metadata`), int_pod(3), int_pod(3)])
  peer.send(2, 1, [int_pod(sinkGlobal.id), string_pod(`${PROTOCOL}Node`), int_pod(3), int_pod(4)])
  peer.send(2, 1, [int_pod(moduleGlobal.id), string_pod(`${PROTOCOL}Module`), int_pod(3), int_pod(5)])
  peer.send(2, 1, [int_pod(factoryGlobal.id), string_pod(`${PROTOCOL}Factory`), int_pod(3), int_pod(6)])
  await service.tick()
  const boundFrames = peer.receive()
  assert.ok(!boundFrames.some(is_error))
  assert.ok(boundFrames.some((frame) => frame.id === 3 && frame.opcode === 0))
  const metaEvents = boundFrames.filter((frame) => frame.id === 3 && frame.opcode === 0)
  assert.ok(metaEvents.some((frame) => args_of(frame)[1] === 'default.audio.sink'))
  const nodeInfo = boundFrames.find((frame) => frame.id === 4 && frame.opcode === 0)
  const nodeArgs = children(nodeInfo)
  assert.equal(nodeArgs[0].value, sinkGlobal.id)
  assert.equal(nodeArgs[4].value >= 1, true)
  assert.equal(dict_of(nodeArgs[8])['media.class'], 'Audio/Sink')
  const moduleInfo = boundFrames.find((frame) => frame.id === 5 && frame.opcode === 0)
  assert.equal(args_of(moduleInfo)[0], moduleGlobal.id)
  assert.equal(args_of(moduleInfo)[1], moduleGlobal.props['module.name'])
  const factoryInfo = boundFrames.find((frame) => frame.id === 6 && frame.opcode === 0)
  assert.equal(args_of(factoryInfo)[1], 'client-node')

  peer.send(4, 2, [int_pod(0x40000011), id_pod(1), int_pod(0), int_pod(0xffffffff), none_pod()])
  await service.tick()
  const paramFrames = peer.receive()
  const params = paramFrames.filter((frame) => frame.id === 4 && frame.opcode === 1)
  assert.equal(params.length, 2)
  const firstParam = children(params[0])[4]
  assert.equal(firstParam.object_type, SPA_TYPE_OBJECT_PropInfo)

  const beforeSink = engine.sinks().find((entry) => entry.name === 'alsa_output.dummy.analog-stereo')
  peer.send(4, 3, [
    id_pod(SPA_PARAM_Props),
    int_pod(0),
    build_props_pod({ paramId: SPA_PARAM_Props, volume: 0.5, mute: true, channelVolumes: [0.5, 0.5] }),
  ])
  await service.tick()
  peer.receive()
  const afterSink = engine.sinks().find((entry) => entry.name === 'alsa_output.dummy.analog-stereo')
  assert.equal(afterSink.mute, true)
  assert.deepEqual(afterSink.volume, [0.5, 0.5])
  assert.notEqual(beforeSink.mute, afterSink.mute)

  peer.send(3, 1, [
    int_pod(0),
    string_pod('default.audio.sink'),
    string_pod('Spa:String:JSON'),
    string_pod('{"name":"custom-sink"}'),
  ])
  await service.tick()
  const metaChanged = peer.receive()
  assert.ok(
    metaChanged.some((frame) => frame.id === 3 && frame.opcode === 0 && args_of(frame)[1] === 'default.audio.sink'),
  )
  assert.equal(service.state.server.default_sink, 'custom-sink')
  assert.equal(default_metadata_value(service.pw, 'default.audio.sink'), 'custom-sink')

  peer.send(99, 1, [int_pod(0)])
  await service.tick()
  const errors = peer.receive().filter(is_error)
  assert.equal(errors.length, 1)
  assert.equal(args_of(errors[0])[0], 99)
  assert.equal(args_of(errors[0])[2], -2)

  peer.send(0, 7, [int_pod(4)])
  await service.tick()
  const removed = peer.receive()
  assert.ok(removed.some((frame) => frame.id === 0 && frame.opcode === 4 && args_of(frame)[0] === 4))
  await service.stop()
})
test('serves pipewire-0 alongside pulse and encodes node params, props and formats', async () => {
  const { service, transport, engine } = await setup()
  const pulse = make_peer(transport, 'pulse')
  const pw = make_peer(transport, 'pipewire')
  await service.tick()
  assert.equal(service.connections.length, 2)
  assert.deepEqual(service.connections.map((entry) => entry.kind), ['pulse', 'pipewire'])
  const pulseFramed = pstream_frame(packet_frame(encode_auth_request({ tag: 1, cookie: COOKIE, version: 35 })))
  assert.equal(transport.client_write(pulse.conn, pulseFramed), null)
  await hello(service, pw)
  await service.tick()
  const pulseReader = pstream_reader()
  const chunk = transport.client_receive(pulse.conn, 1 << 20)
  assert.ok(chunk !== null && chunk.bytes.length > 0)
  assert.equal(pulseReader.feed(chunk.bytes, chunk.fds), null)
  assert.ok(pulseReader.next().ok)
  pw.send(0, 2, [int_pod(0), int_pod(0x40000001)])
  await service.tick()
  assert.ok(pw.receive().some((frame) => frame.id === 0 && frame.opcode === 1))

  const format = build_format_pod({
    format: SPA_AUDIO_FORMAT_F32_LE,
    rate: 48000,
    channels: 2,
    positions: [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR],
    paramId: 4,
  })
  const pod = parse_pod(format)
  assert.equal(pod.type, SPA_TYPE_Object)
  assert.equal(pod.object_type, SPA_TYPE_OBJECT_Format)
  assert.equal(pod_prop_value(pod, SPA_FORMAT_AUDIO_format), SPA_AUDIO_FORMAT_F32_LE)
  assert.equal(engine.streams().length, 0)
  assert.equal(SAMPLE_FLOAT32LE, 5)
  assert.equal(SAMPLE_S16LE, 3)
  await service.stop()
})
