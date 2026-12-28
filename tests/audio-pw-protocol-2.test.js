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
test('client-node creates stream, transport, autoconnect links and cleans up', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await hello(service, peer)
  peer.send(0, 5, [int_pod(3), int_pod(2)])
  await service.tick()
  const globals = global_events(peer.receive())
  const sinkGlobal = globals.find((entry) =>
    entry.type === `${PROTOCOL}Node` && entry.props['media.class'] === 'Audio/Sink'
  )
  const sourceGlobal = globals.find((entry) =>
    entry.type === `${PROTOCOL}Node` && entry.props['media.class'] === 'Audio/Source'
  )
  assert.ok(sinkGlobal && sourceGlobal)

  const format = build_format_pod({
    format: SPA_AUDIO_FORMAT_F32_LE,
    rate: 48000,
    channels: 2,
    positions: [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR],
    paramId: 4,
  })
  const streamProps = {
    'media.class': 'Stream/Output/Audio',
    'node.name': 'teststream',
    'audio.channels': '2',
    'audio.position': 'FL,FR',
    'application.name': 'pw-tester',
  }
  peer.send(0, 6, [
    string_pod('client-node'),
    string_pod(`${PROTOCOL}ClientNode`),
    int_pod(6),
    dict_pod(streamProps),
    int_pod(3),
  ])
  await service.tick()
  const created = peer.receive()
  assert.ok(!created.some(is_error))
  const streamBound = created.find((frame) => frame.id === 0 && frame.opcode === 8)
  assert.ok(streamBound)
  const streamBoundArgs = children(streamBound)
  assert.equal(streamBoundArgs[0].value, 3)
  const streamNodeGlobal = streamBoundArgs[1].value
  assert.ok(Number.isInteger(streamNodeGlobal))
  const addPorts = created.filter((frame) => frame.id === 3 && frame.opcode === 5)
  assert.equal(addPorts.length, 2)
  assert.deepEqual(addPorts.map((frame) => args_of(frame)[0]), [1, 1])
  const addMem = created.filter((frame) => frame.id === 0 && frame.opcode === 6)
  assert.equal(addMem.length, 2)
  assert.equal(addMem[0].nFds, 1)
  assert.equal(addMem[1].nFds, 1)
  const transportEvent = created.find((frame) => frame.id === 3 && frame.opcode === 0)
  assert.ok(transportEvent)
  assert.equal(transportEvent.nFds, 2)
  assert.equal(children(transportEvent)[0].type, 18)
  const activation = created.find((frame) => frame.id === 3 && frame.opcode === 10)
  assert.ok(activation && activation.nFds === 1)
  assert.ok(created.some((frame) => frame.id === 3 && frame.opcode === 2))
  assert.ok(created.some((frame) => frame.id === 3 && frame.opcode === 8))
  assert.ok(created.some((frame) => frame.id === 3 && frame.opcode === 9))

  const streams = engine.streams()
  assert.equal(streams.length, 1)
  assert.equal(streams[0].direction, 'playback')
  assert.equal(streams[0].format, SAMPLE_FLOAT32LE)
  assert.equal(streams[0].rate, 48000)
  assert.equal(streams[0].channels, 2)
  assert.equal(streams[0].name, 'teststream')
  assert.equal(service.pw.links.size, 2)
  for (const link of service.pw.links.values()) {
    assert.equal(link.state, 4)
    assert.equal(link.outputPort.nodeId, streamNodeGlobal)
    assert.equal(link.inputPort.nodeId, sinkGlobal.id)
  }

  const info = struct_pod([
    int_pod(64),
    int_pod(64),
    int_pod(0),
    int_pod(0),
    int_pod(1),
    string_pod('node.name'),
    string_pod('renamed'),
    int_pod(0),
  ])
  peer.send(3, 2, [int_pod(3), int_pod(0), info])
  peer.send(3, 3, [
    int_pod(1),
    int_pod(0),
    int_pod(3),
    int_pod(1),
    format,
    struct_pod([long_pod(0), long_pod(0), int_pod(0), int_pod(1), id_pod(4), int_pod(1)]),
  ])
  peer.send(3, 4, [bool_pod(true)])
  await service.tick()
  const updated = peer.receive()
  assert.ok(!updated.some(is_error))
  const streamNode = service.pw.nodes.get(streamNodeGlobal)
  assert.equal(streamNode.props['node.name'], 'renamed')
  assert.equal(streamNode.ports[0].param_pods(4).length, 1)
  assert.equal(engine.streams()[0].started, true)
  assert.equal(engine.streams()[0].corked, false)

  peer.send(0, 6, [
    string_pod('client-node'),
    string_pod(`${PROTOCOL}ClientNode`),
    int_pod(6),
    dict_pod({
      'media.class': 'Stream/Input/Audio',
      'node.name': 'testrecord',
      'audio.channels': '2',
      'audio.position': 'FL,FR',
    }),
    int_pod(4),
  ])
  await service.tick()
  const recordFrames = peer.receive()
  assert.ok(!recordFrames.some(is_error))
  const recordBound = recordFrames.find((frame) => frame.id === 0 && frame.opcode === 8)
  const recordNodeGlobal = children(recordBound)[1].value
  assert.equal(engine.streams().length, 2)
  assert.equal(engine.streams()[1].direction, 'record')
  assert.equal(service.pw.links.size, 4)
  for (const link of service.pw.links.values()) {
    if (link.inputPort.nodeId !== recordNodeGlobal) continue
    assert.equal(link.outputPort.nodeId, sourceGlobal.id)
  }

  peer.send(0, 6, [
    string_pod('link-factory'),
    string_pod(`${PROTOCOL}Link`),
    int_pod(3),
    dict_pod({
      'link.output.node': 'alsa_input.dummy.analog-stereo',
      'link.output.port': 'capture_FL',
      'link.input.node': 'alsa_output.dummy.analog-stereo',
      'link.input.port': 'playback_FR',
    }),
    int_pod(5),
  ])
  await service.tick()
  const linkFrames = peer.receive()
  assert.ok(!linkFrames.some(is_error))
  assert.ok(linkFrames.some((frame) => frame.id === 0 && frame.opcode === 8))
  const linkInfo = linkFrames.find((frame) => frame.id === 5 && frame.opcode === 0)
  assert.ok(linkInfo)
  assert.equal(service.pw.links.size, 5)

  peer.send(5, 0, [])
  peer.send(0, 7, [int_pod(3)])
  await service.tick()
  const destroyed = peer.receive()
  assert.ok(destroyed.some((frame) => frame.id === 0 && frame.opcode === 4 && args_of(frame)[0] === 3))
  assert.equal(service.pw.nodes.has(streamNodeGlobal), false)
  assert.equal(engine.streams().some((entry) => entry.direction === 'playback'), false)
  assert.equal(service.pw.client_nodes.size, 1)

  peer.send(0, 7, [int_pod(4)])
  await service.tick()
  peer.receive()
  assert.equal(engine.streams().length, 0)
  assert.equal(service.pw.client_nodes.size, 0)
  assert.equal(service.pw.links.size, 1)
  await service.stop()
})
