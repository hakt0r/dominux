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

export const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
export const UID = 1000
export const PROTOCOL = 'PipeWire:Interface:'

export const setup = async (options = {}) => {
  const transport = options.transport ?? create_memory_transport({ peer_uid: UID })
  const engine = options.engine ?? create_fake_engine()
  const service = await create_service({
    config: { latency_preset: 'normal', sample_rate: 48000 },
    transport,
    engine,
    cookie: COOKIE,
    uid: UID,
    server_cookie: 0x11223344,
    env: { USER: 'tester', HOSTNAME: 'pw-host' },
    ...(options.service ?? {}),
  })
  assert.ok(!(service instanceof Error), service?.message)
  return { service, transport, engine }
}

export const make_peer = (transport, name = 'pipewire') => {
  const conn = transport.connect(name, { peer_uid: UID })
  assert.ok(!(conn instanceof Error), conn?.message)
  const reader = create_reader()
  let seq = 0
  const send = (id, opcode, args = [], fds = []) => {
    const payload = struct_pod(args)
    const bytes = encode_frame({ id, opcode, seq: seq++, payload, fds })
    assert.ok(!(bytes instanceof Error), bytes?.message)
    const written = transport.client_write(conn, bytes, fds)
    assert.equal(written, null, written?.message)
  }
  const receive = () => {
    const frames = []
    for (;;) {
      const chunk = transport.client_receive(conn, 1 << 20)
      if (chunk === null) break
      if (chunk.bytes.length > 0) {
        const failure = reader.feed(chunk.bytes, chunk.fds)
        assert.equal(failure instanceof Error, false, failure?.message)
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
    return frames
  }
  return { conn, send, receive }
}

export const children = (frame) => {
  const pod = parse_pod(frame.payload)
  assert.ok(!(pod instanceof Error), pod?.message)
  return pod.children ?? []
}

export const args_of = (frame) => children(frame).map((pod) => pod_first_value(pod))
export const dict_of = (pod) => pod_get_dict(pod)
export const is_error = (frame) => frame.id === 0 && frame.opcode === 3

export const global_events = (frames) => {
  const entries = []
  for (const frame of frames) {
    if (frame.opcode !== 0) continue
    const pod = parse_pod(frame.payload)
    if (pod instanceof Error) continue
    const ch = pod.children ?? []
    if (ch.length === 5 && typeof ch[2]?.value === 'string' && ch[2].value.startsWith(PROTOCOL)) {
      entries.push({
        id: ch[0].value,
        permissions: ch[1].value,
        type: ch[2].value,
        version: ch[3].value,
        props: dict_of(ch[4]),
        frame,
      })
    }
  }
  return entries
}

export const hello = async (service, peer) => {
  peer.send(0, 1, [int_pod(4)])
  await service.tick()
  const frames = peer.receive()
  assert.ok(frames.some((frame) => frame.id === 0 && frame.opcode === 0))
  return frames
}
