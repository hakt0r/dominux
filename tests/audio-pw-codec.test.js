// audio pw codec — PipeWire framing, SPA pod and SPA format golden tests.

import { assert, test } from 'test:runner'
import {
  SPA_AUDIO_CHANNEL_FL,
  SPA_AUDIO_CHANNEL_FR,
  SPA_AUDIO_FORMAT_F32_LE,
  SPA_AUDIO_FORMAT_S16_LE,
  SPA_CHOICE_Enum,
  SPA_CHOICE_Flags,
  SPA_CHOICE_Range,
  SPA_DATA_MemFd,
  SPA_FORMAT_AUDIO_channels,
  SPA_FORMAT_AUDIO_format,
  SPA_FORMAT_AUDIO_position,
  SPA_FORMAT_AUDIO_rate,
  SPA_FORMAT_mediaSubtype,
  SPA_FORMAT_mediaType,
  SPA_ID_INVALID,
  SPA_IO_Buffers,
  SPA_IO_Position,
  SPA_MEDIA_SUBTYPE_raw,
  SPA_MEDIA_TYPE_audio,
  SPA_NODE_COMMAND_Start,
  SPA_PARAM_Buffers,
  SPA_PARAM_EnumFormat,
  SPA_PARAM_Format,
  SPA_PARAM_Props,
  SPA_TYPE_Array,
  SPA_TYPE_Choice,
  SPA_TYPE_COMMAND_Node,
  SPA_TYPE_Int,
  SPA_TYPE_None,
  SPA_TYPE_Object,
  SPA_TYPE_OBJECT_Format,
  SPA_TYPE_OBJECT_ParamBuffers,
  SPA_TYPE_OBJECT_Props,
  SPA_TYPE_String,
  SPA_TYPE_Struct,
} from '../src/audio/pw/constants.js'
import {
  array_pod,
  bool_pod,
  choice_pod,
  dict_pod,
  fd_pod,
  id_pod,
  int_pod,
  long_pod,
  none_pod,
  object_pod,
  parse_pod,
  parse_pods,
  pod_bytes,
  pod_first_value,
  pod_get_dict,
  pod_prop,
  pod_prop_value,
  prop,
  string_pod,
  struct_pod,
} from '../src/audio/pw/pod.js'
import {
  build_buffers_pod,
  build_command_pod,
  build_enum_format_pod,
  build_format_pod,
  build_prop_info_pods,
  build_props_pod,
  default_spa_positions,
  format_info_from_pulse,
  is_none_pod,
  parse_audio_format,
  parse_buffers_pod,
  parse_command_pod,
  parse_props_pod,
  pulse_from_spa_format,
  pulse_to_spa_format,
  pulse_to_spa_position,
  spa_to_pulse_format,
  spa_to_pulse_position,
} from '../src/audio/pw/spa_format.js'
import {
  create_reader,
  create_writer,
  decode_frame,
  encode_frame,
  encode_header,
  HDR_SIZE,
  HDR_SIZE_V0,
  PROTOCOL_VERSION,
} from '../src/audio/pw/wire.js'
import { create_metadata_store, parse_default_name } from '../src/audio/pw/metadata.js'
import {
  default_engine_node_pods,
  engine_node_record,
  engine_port_record,
  enumerate_record_pods,
  parse_port_format,
} from '../src/audio/pw/objects.js'
import { DEFAULT_SINK, DEFAULT_SOURCE } from '../src/audio/engine_model.js'
import { SAMPLE_FLOAT32LE, SAMPLE_S16LE } from '../src/audio/pulse/constants.js'

const hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const from_hex = (text) => Uint8Array.from(text.match(/../g).map((pair) => Number.parseInt(pair, 16)))

test('wire encodes v3 headers, frames and fds with golden bytes', () => {
  const header = encode_header({ id: 0, opcode: 1, seq: 0, n_fds: 0, size: 24 })
  assert.equal(header.length, HDR_SIZE)
  assert.equal(hex(header), '00000000180000010000000000000000')
  const hello = from_hex('100000000e00000004000000040000000400000000000000')
  const frame = encode_frame({ id: 0, opcode: 1, seq: 0, payload: hello })
  assert.equal(hex(frame), '00000000180000010000000000000000' + hex(hello))
  const with_fd = encode_frame({ id: 2, opcode: 5, seq: 9, payload: hello, fds: [7] })
  const view = new DataView(with_fd.buffer)
  assert.equal(view.getUint32(0, true), 2)
  assert.equal(view.getUint32(4, true), (5 << 24) | 24)
  assert.equal(view.getUint32(8, true), 9)
  assert.equal(view.getUint32(12, true), 1)
  assert.equal(encode_frame({ id: 0, opcode: 0, payload: new Uint8Array(0x1000000) }) instanceof Error, true)
})

test('wire reader handles partial frames, legacy v0 and writer fds', () => {
  const payload = struct_pod([int_pod(4)])
  const frame = encode_frame({ id: 0, opcode: 1, seq: 0, payload }, 0)
  assert.equal(frame.length, HDR_SIZE_V0 + payload.length)
  const reader = create_reader()
  assert.equal(reader.feed(frame.slice(0, 5), []), null)
  assert.equal(reader.next().partial, true)
  reader.feed(frame.slice(5), [])
  const next = reader.next()
  assert.ok(next.ok)
  assert.equal(next.value.version, 0)
  assert.equal(next.value.opcode, 1)
  assert.equal(next.value.id, 0)
  assert.equal(hex(next.value.payload), hex(payload))
  assert.equal(reader.next().partial, true)

  const v3 = create_reader()
  const big = encode_frame({ id: 3, opcode: 2, seq: 7, payload: struct_pod([int_pod(1)]), fds: [4, 5] })
  v3.feed(big.slice(0, 10), [4, 5])
  assert.equal(v3.next().partial, true)
  v3.feed(big.slice(10), [])
  const done = v3.next()
  assert.ok(done.ok)
  assert.equal(done.value.version, PROTOCOL_VERSION)
  assert.deepEqual(done.value.fds, [4, 5])
  assert.equal(v3.pending_fds(), 0)

  const missing = create_reader()
  missing.feed(encode_frame({ id: 0, opcode: 2, seq: 0, payload: none_pod(), fds: [1] }), [])
  const failed = missing.next()
  assert.equal(failed.ok, false)
  assert.equal(failed.partial, false)
  assert.match(failed.error.message, /missing ancillary fds/)

  const writer = create_writer()
  writer.write_message({ id: 4, opcode: 6, payload: payload, fds: [9, 10] })
  const first = writer.drain(20)
  assert.equal(first.bytes.length, 20)
  assert.deepEqual(first.ancillaries, [{ offset: 0, fds: [9, 10] }])
  const rest = writer.drain(1024)
  assert.equal(writer.pending_bytes(), 0)
  assert.equal(first.bytes.length + rest.bytes.length, HDR_SIZE + payload.length)
  const decoded = decode_frame(new Uint8Array([...first.bytes, ...rest.bytes]))
  assert.ok(decoded.ok)
  assert.equal(decoded.value.id, 4)
  assert.equal(decoded.value.opcode, 6)
})

test('SPA pod encodes and parses primitive and container types', () => {
  const hello = struct_pod([int_pod(4)])
  assert.equal(hex(hello), '100000000e00000004000000040000000400000000000000')
  assert.equal(SPA_TYPE_Struct, 14)
  assert.equal(SPA_TYPE_Object, 15)
  for (
    const pod of [
      none_pod(),
      bool_pod(true),
      id_pod(0xdeadbeef),
      int_pod(-7),
      long_pod(123456),
      string_pod('hello'),
      fd_pod(2),
    ]
  ) {
    const parsed = parse_pod(pod)
    assert.ok(!(parsed instanceof Error), parsed?.message)
  }
  const text = parse_pod(string_pod('hello'))
  assert.equal(text.type, SPA_TYPE_String)
  assert.equal(text.value, 'hello')
  const dict = parse_pod(struct_pod([dict_pod({ 'node.name': 'sink', 'audio.channels': '2' })]))
  assert.deepEqual(pod_get_dict(dict.children[0]), { 'node.name': 'sink', 'audio.channels': '2' })
  const array = parse_pod(array_pod(SPA_TYPE_Int, 4, [1, 2, 3]))
  assert.equal(array.type, SPA_TYPE_Array)
  assert.deepEqual(array.values, [1, 2, 3])
  const choice = parse_pod(choice_pod(SPA_CHOICE_Range, SPA_TYPE_Int, 4, [48000, 1, 192000]))
  assert.equal(choice.type, SPA_TYPE_Choice)
  assert.equal(choice.choice_type, SPA_CHOICE_Range)
  assert.deepEqual(choice.values, [48000, 1, 192000])
  assert.equal(pod_first_value(choice), 48000)
  const pods = parse_pods(new Uint8Array([...int_pod(1), ...string_pod('x')]))
  assert.equal(pods.length, 2)
  assert.equal(pod_first_value(pods[1]), 'x')
  assert.equal(parse_pod(new Uint8Array([0, 0, 0, 0])) instanceof Error, true)
  assert.equal(pod_bytes(dict).length % 8, 0)
  assert.equal(is_none_pod(parse_pod(none_pod())), true)
})

test('SPA object pods round trip format, buffers, props and commands', () => {
  const format = build_format_pod({
    format: SPA_AUDIO_FORMAT_F32_LE,
    rate: 48000,
    channels: 2,
    positions: [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR],
    paramId: SPA_PARAM_Format,
  })
  const formatPod = parse_pod(format)
  assert.equal(formatPod.type, SPA_TYPE_Object)
  assert.equal(formatPod.object_type, SPA_TYPE_OBJECT_Format)
  assert.equal(formatPod.object_id, SPA_PARAM_Format)
  assert.equal(pod_prop_value(formatPod, SPA_FORMAT_mediaType), SPA_MEDIA_TYPE_audio)
  assert.equal(pod_prop_value(formatPod, SPA_FORMAT_mediaSubtype), SPA_MEDIA_SUBTYPE_raw)
  const parsedFormat = parse_audio_format(format)
  assert.equal(parsedFormat instanceof Error, false)
  assert.equal(parsedFormat.format, SPA_AUDIO_FORMAT_F32_LE)
  assert.equal(parsedFormat.rate, 48000)
  assert.equal(parsedFormat.channels, 2)
  assert.deepEqual(parsedFormat.positions, [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR])

  const enumFormat = build_enum_format_pod({
    format: SPA_AUDIO_FORMAT_F32_LE,
    formats: [SPA_AUDIO_FORMAT_F32_LE, SPA_AUDIO_FORMAT_S16_LE],
    rate: 48000,
    channels: 2,
    paramId: SPA_PARAM_EnumFormat,
  })
  const enumPod = parse_pod(enumFormat)
  assert.equal(enumPod.object_id, SPA_PARAM_EnumFormat)
  const formatChoice = pod_prop(enumPod, SPA_FORMAT_AUDIO_format)
  assert.equal(formatChoice.type, SPA_TYPE_Choice)
  assert.equal(formatChoice.choice_type, SPA_CHOICE_Enum)
  assert.deepEqual(formatChoice.values, [SPA_AUDIO_FORMAT_F32_LE, SPA_AUDIO_FORMAT_S16_LE])
  assert.equal(parse_audio_format(enumFormat).format, SPA_AUDIO_FORMAT_F32_LE)

  const buffers = build_buffers_pod({ paramId: SPA_PARAM_Buffers, buffers: 4, size: 8192, stride: 8 })
  const parsedBuffers = parse_buffers_pod(buffers)
  assert.equal(parsedBuffers.buffers, 4)
  assert.equal(parsedBuffers.size, 8192)
  assert.equal(parsedBuffers.stride, 8)
  assert.equal(parse_pod(buffers).object_type, SPA_TYPE_OBJECT_ParamBuffers)
  const dataType = pod_prop(parse_pod(buffers), 6)
  assert.equal(dataType.choice_type, SPA_CHOICE_Flags)
  assert.equal(dataType.values[0], (1 << 1) | (1 << 2))

  const props = build_props_pod({
    paramId: SPA_PARAM_Props,
    volume: 0.5,
    mute: true,
    channelVolumes: [0.5, 0.5],
    channelMap: [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR],
  })
  assert.equal(parse_pod(props).object_type, SPA_TYPE_OBJECT_Props)
  const parsedProps = parse_props_pod(props)
  assert.equal(parsedProps.volume, 0.5)
  assert.equal(parsedProps.mute, true)
  assert.deepEqual(parsedProps.channelVolumes, [0.5, 0.5])
  assert.deepEqual(parsedProps.channelMap, [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR])
  assert.equal(build_prop_info_pods().length, 2)

  const command = build_command_pod(SPA_NODE_COMMAND_Start)
  assert.equal(parse_pod(command).object_type, SPA_TYPE_COMMAND_Node)
  assert.equal(parse_command_pod(command), SPA_NODE_COMMAND_Start)
  assert.equal(parse_audio_format(object_pod(SPA_TYPE_OBJECT_Props, 2, [])) instanceof Error, true)
  assert.equal(parse_buffers_pod(format) instanceof Error, true)
  assert.equal(parse_props_pod(format) instanceof Error, true)
  assert.equal(parse_command_pod(format) instanceof Error, true)
})

test('SPA/Pulse format, channel and buffer mapping helpers agree', () => {
  assert.equal(pulse_to_spa_format(SAMPLE_FLOAT32LE), SPA_AUDIO_FORMAT_F32_LE)
  assert.equal(pulse_to_spa_format(SAMPLE_S16LE), SPA_AUDIO_FORMAT_S16_LE)
  assert.equal(spa_to_pulse_format(SPA_AUDIO_FORMAT_F32_LE), SAMPLE_FLOAT32LE)
  assert.equal(spa_to_pulse_format(SPA_AUDIO_FORMAT_S16_LE), SAMPLE_S16LE)
  assert.equal(spa_to_pulse_format(0xdead), null)
  assert.equal(pulse_to_spa_position(1), SPA_AUDIO_CHANNEL_FL)
  assert.equal(spa_to_pulse_position(SPA_AUDIO_CHANNEL_FR), 2)
  assert.deepEqual(default_spa_positions(1), [2])
  assert.deepEqual(default_spa_positions(2), [SPA_AUDIO_CHANNEL_FL, SPA_AUDIO_CHANNEL_FR])
  const info = format_info_from_pulse(DEFAULT_SINK.sample_spec, DEFAULT_SINK.channel_map)
  assert.equal(info.format, pulse_to_spa_format(DEFAULT_SINK.sample_spec.format))
  assert.equal(info.rate, DEFAULT_SINK.sample_spec.rate)
  assert.equal(info.channels, 2)
  const pulse = pulse_from_spa_format({ format: SPA_AUDIO_FORMAT_F32_LE, rate: 44100, channels: 1 })
  assert.equal(pulse.format, SAMPLE_FLOAT32LE)
  assert.equal(pulse.rate, 44100)
  assert.equal(pulse.channels, 1)
})

test('engine node and port records expose enumerable SPA params', () => {
  const sink = engine_node_record({ ...DEFAULT_SINK }, 'sink')
  assert.equal(sink.props['media.class'], 'Audio/Sink')
  assert.equal(sink.port_specs.length, 4)
  const source = engine_node_record({ ...DEFAULT_SOURCE }, 'source')
  assert.equal(source.props['media.class'], 'Audio/Source')
  assert.equal(source.port_specs.length, 2)
  const port = engine_port_record({ ...sink, id: 11 }, sink.port_specs[0])
  assert.equal(port.direction, 0)
  assert.equal(port.channel, 'FL')
  const enumerated = enumerate_record_pods(sink, 0xffffffff, 0, 8)
  assert.equal(enumerated.length, 5)
  assert.equal(enumerated[0].id, 1)
  assert.equal(enumerated[0].index, 0)
  assert.equal(enumerated[1].id, 1)
  assert.equal(enumerated[1].index, 1)
  const propsPods = default_engine_node_pods(sink, SPA_PARAM_Props)
  assert.equal(propsPods.length, 1)
  const parsedProps = parse_props_pod(propsPods[0])
  assert.equal(parsedProps.mute, false)
  const portPods = enumerate_record_pods(port, 0xffffffff, 0, 8)
  assert.ok(portPods.length >= 3)
  const parsedPortFormat = parse_port_format(portPods[0].param)
  assert.equal(parsedPortFormat instanceof Error, false)
  assert.equal(parsedPortFormat.mediaType, SPA_MEDIA_TYPE_audio)
  assert.equal(parse_port_format(new Uint8Array(4)) instanceof Error, true)
  assert.equal(pod_prop(parse_pod(portPods[0].param), SPA_FORMAT_AUDIO_format) !== null, true)
})

test('metadata store emits changes and parses default names', () => {
  const events = []
  const store = create_metadata_store({
    on_change: (event) => {
      events.push(event)
    },
  })
  assert.equal(store.set(0, 'default.audio.sink', 'Spa:String:JSON', '{"name":"sink-a"}'), true)
  assert.equal(store.set(0, 'default.audio.sink', 'Spa:String:JSON', '{"name":"sink-a"}'), false)
  assert.equal(store.get(0, 'default.audio.sink'), '{"name":"sink-a"}')
  assert.equal(store.set(0, 'default.audio.sink', null, null), true)
  assert.equal(store.get(0, 'default.audio.sink'), null)
  store.set(4, 'key', 'text', 'value')
  assert.equal(store.list().length, 1)
  assert.equal(store.clear_subject(4), true)
  assert.equal(store.set(0, 'a', null, '1'), true)
  store.set_json(0, 'json', { name: 'x' })
  assert.equal(parse_default_name(store.get(0, 'json')), 'x')
  assert.equal(parse_default_name('not json'), null)
  assert.equal(parse_default_name('[]'), null)
  assert.equal(parse_default_name('{"name":""}'), null)
  store.clear()
  return Promise.resolve().then(() => {
    assert.ok(events.length >= 4)
  })
})
