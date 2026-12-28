// audio service — bounded loop, slow readers, control surface and worker boot.

import { test, assert } from 'test:runner'
import { create_fake_engine } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { create_service } from '../src/audio/service.js'
import { run_audio } from '../src/subsystems/audio/index.js'
import { normalize_state as tray_normalize } from '../src/tray/audio/state.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  COMMAND_CREATE_PLAYBACK_STREAM,
  COMMAND_GET_SERVER_INFO,
  COMMAND_GET_SINK_INFO_LIST,
  COMMAND_REPLY,
  INVALID_INDEX,
  SAMPLE_S16LE,
  VOLUME_NORM,
} from '../src/audio/pulse/constants.js'
import { encode_auth_request, encode_client_name } from '../src/audio/pulse/auth.js'
import { create_reader as stream_reader, encode_frame, packet_frame } from '../src/audio/pulse/pstream.js'
import { create_reader as tag_reader, create_writer } from '../src/audio/pulse/tagstruct.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const MAX_U32 = 0xffffffff
const STEREO = { channels: 2, positions: [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT] }
const SPEC = { format: SAMPLE_S16LE, channels: 2, rate: 48000 }
const NORM_VOLUME = { channels: 2, values: [VOLUME_NORM, VOLUME_NORM] }

const the_error = (error) => error
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const take = (result) => {
  assert.ok(result.ok, result.error?.message)
  return result.value
}
const u32 = (reader) => take(reader.read_u32())
const str = (reader) => take(reader.read_string())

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
    env: { USER: 'tester', HOSTNAME: 'audio-host' },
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
  const send_payload = (payload) => {
    const framed = encode_frame(packet_frame(payload))
    assert.ok(!(framed instanceof Error), framed?.message)
    const failure = transport.client_write(conn, framed)
    assert.equal(failure, null, failure?.message)
  }
  return { conn, receive, send_payload }
}

const open_packet = (frame) => {
  assert.equal(frame.kind, 'packet')
  const reader = tag_reader(frame.payload)
  return { command: u32(reader), tag: u32(reader), reader }
}

const authenticate = async (service, peer, name = 'paplay') => {
  peer.send_payload(encode_auth_request({ tag: 1, cookie: COOKIE, version: 35 }))
  await service.tick()
  peer.receive()
  peer.send_payload(encode_client_name({ tag: 2, version: 35, proplist: new Map([['application.name', name]]) }))
  await service.tick()
  return peer.receive()
}

const call = async (service, peer, command, tag, build = () => {}) => {
  const writer = create_writer()
  writer.u32(command)
  writer.u32(tag)
  build(writer)
  const payload = writer.bytes()
  peer.send_payload(payload)
  await service.tick()
  return peer.receive()
}

const build_playback = (writer, media = 'Song') => {
  writer.sample_spec(SPEC)
  writer.channel_map(STEREO)
  writer.u32(INVALID_INDEX)
  writer.string(null)
  writer.u32(MAX_U32)
  writer.boolean(false)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(MAX_U32)
  writer.u32(0)
  writer.cvolume(NORM_VOLUME)
  for (let index = 0; index < 7; index += 1) writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.proplist(new Map([['application.name', 'Music'], ['media.name', media]]))
  writer.boolean(true)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.boolean(false)
  writer.u8(0)
}

const control = async (service, request) => JSON.parse(await service.control_line(JSON.stringify(request)))

test('tick bounds accepts and per-client reads', async () => {
  const { service, transport } = await setup({
    service: { limits: { accept_per_tick: 1, reads_per_client: 1 } },
  })
  const first = make_peer(transport)
  make_peer(transport)
  await service.tick()
  assert.equal(service.connections.length, 1)
  await service.tick()
  assert.equal(service.connections.length, 2)
  await authenticate(service, first)
  const writer_a = create_writer()
  writer_a.u32(COMMAND_GET_SERVER_INFO)
  writer_a.u32(10)
  const writer_b = create_writer()
  writer_b.u32(COMMAND_GET_SERVER_INFO)
  writer_b.u32(11)
  transport.client_write(first.conn, encode_frame(packet_frame(writer_a.bytes())))
  transport.client_write(first.conn, encode_frame(packet_frame(writer_b.bytes())))
  await service.tick()
  const first_tick = first.receive().filter((frame) => frame.kind === 'packet').map(open_packet)
  assert.deepEqual(first_tick.map((entry) => entry.tag), [10])
  await service.tick()
  const second_tick = first.receive().filter((frame) => frame.kind === 'packet').map(open_packet)
  assert.deepEqual(second_tick.map((entry) => entry.tag), [11])
  await service.stop()
})

test('slow readers overflow and close while fast clients keep working', async () => {
  const { service, transport } = await setup({
    service: { limits: { max_outbox: 512 } },
  })
  const fast = make_peer(transport)
  await authenticate(service, fast, 'fast')
  const slow = make_peer(transport)
  await authenticate(service, slow, 'slow')
  transport.set_write_limit(slow.conn, 5)
  const request = encode_frame(packet_frame((() => {
    const writer = create_writer()
    writer.u32(COMMAND_GET_SINK_INFO_LIST)
    writer.u32(20)
    return writer.bytes()
  })()))
  for (let index = 0; index < 8; index += 1) transport.client_write(slow.conn, request)
  await service.tick()
  assert.equal(service.connections.length, 1)
  assert.equal(service.connections[0].client_index, 0)
  const reply = open_packet((await call(service, fast, COMMAND_GET_SERVER_INFO, 30)).find((frame) =>
    frame.kind === 'packet' && open_packet(frame).tag === 30))
  assert.equal(str(reply.reader), 'dominux')
  assert.equal(slow.receive().some((frame) => frame.kind === 'packet'), false)
  await service.stop()
})

test('snapshot matches the tray audio model and includes stream nodes', async () => {
  const { service, transport } = await setup({
    engine_options: { levels: { sink: [0.25, 0.5], source: [0.75, 1] } },
  })
  const peer = make_peer(transport)
  await authenticate(service, peer, 'Music')
  await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 40, (writer) => build_playback(writer, 'Song'))
  const raw = await service.snapshot()
  assert.equal(raw.sink, 'alsa_output.dummy.analog-stereo')
  assert.equal(raw.source, 'alsa_input.dummy.analog-stereo')
  assert.deepEqual(raw.levels, { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(raw.devices.length, 1)
  assert.equal(raw.nodes.length, 3)
  assert.deepEqual(raw.nodes.map((node) => node.class), ['Audio/Sink', 'Audio/Source', 'Stream/Output/Audio'])
  const playable = raw.nodes[2]
  assert.equal(playable.app, 'Music')
  assert.equal(playable.media, 'Song')
  assert.equal(playable.id, 2000)
  const normalized = tray_normalize(raw)
  assert.equal(normalized.sink, raw.sink)
  assert.equal(normalized.source, raw.source)
  assert.equal(normalized.devices[0].form_factor, 'speaker')
  assert.equal(normalized.devices[0].profile, 1)
  assert.equal(normalized.nodes[0].kind, 'sink')
  assert.equal(normalized.nodes[1].kind, 'source')
  assert.equal(normalized.nodes[2].kind, 'stream-sink')
  assert.equal(normalized.nodes[2].percent, 100)
  assert.deepEqual(normalized.levels.sink, [0.25, 0.5])
  await service.stop()
})

test('JSON-lines control surface reads and mutates state with cubic volumes', async () => {
  const { service, transport, engine } = await setup()
  const peer = make_peer(transport)
  await authenticate(service, peer, 'Music')
  await call(service, peer, COMMAND_CREATE_PLAYBACK_STREAM, 50, (writer) => build_playback(writer, 'Song'))

  const snapshot = await control(service, { op: 'snapshot' })
  assert.equal(snapshot.ok, true)
  assert.equal(snapshot.state.nodes.length, 3)
  const levels = await control(service, { op: 'levels' })
  assert.deepEqual(levels.levels, { sink: [0, 0], source: [0, 0] })
  const devices = await control(service, { op: 'devices' })
  assert.equal(devices.devices.length, 1)

  const volume = await control(service, {
    op: 'set_volume',
    kind: 'sink',
    name: 'alsa_output.dummy.analog-stereo',
    percent: 50,
  })
  assert.equal(volume.ok, true)
  assert.deepEqual(engine.sinks()[0].volume, [0.125, 0.125])
  assert.equal(volume.state.nodes[0].volume, 0.125)
  assert.equal(tray_normalize(volume.state).nodes[0].percent, 50)
  const muted = await control(service, {
    op: 'set_mute',
    kind: 'sink',
    name: 'alsa_output.dummy.analog-stereo',
    mute: true,
  })
  assert.equal(muted.ok, true)
  assert.equal(engine.sinks()[0].mute, true)
  assert.equal(muted.state.nodes[0].mute, true)

  const stream_volume = await control(service, { op: 'set_volume', kind: 'stream', index: 0, percent: 50 })
  assert.equal(stream_volume.ok, true)
  assert.deepEqual(engine.streams()[0].volume, [0.125, 0.125])
  const stream_node = stream_volume.state.nodes.find((node) => node.class === 'Stream/Output/Audio')
  assert.equal(stream_node.volume, 0.125)
  assert.equal(tray_normalize(stream_volume.state).nodes.find((node) => node.stream).percent, 50)
  const stream_mute = await control(service, { op: 'set_mute', kind: 'stream', index: 0, mute: true })
  assert.equal(stream_mute.ok, true)
  assert.equal(engine.streams()[0].mute, true)

  const default_set = await control(service, {
    op: 'set_default',
    name: 'alsa_input.dummy.analog-stereo',
    source: true,
  })
  assert.equal(default_set.ok, true)
  assert.equal(default_set.state.source, 'alsa_input.dummy.analog-stereo')
  const profile = await control(service, { op: 'set_profile', id: 10, profile: 0 })
  assert.equal(profile.ok, true)
  assert.equal(engine.devices()[0].profile, 0)
  const bad_profile = await control(service, { op: 'set_profile', id: 99, profile: 0 })
  assert.equal(bad_profile.ok, false)
  const bad_op = await control(service, { op: 'bogus' })
  assert.equal(bad_op.ok, false)
  const bad_json = JSON.parse(await service.control_line('{nope'))
  assert.equal(bad_json.ok, false)
  assert.ok(bad_json.error.includes('invalid control JSON'))
  await service.stop()
})

test('worker run_audio boots ready, adopts inherited fds and stops on abort', async () => {
  const controller = new AbortController()
  const transport = create_memory_transport({ peer_uid: UID })
  const listened = []
  const original_listen = transport.listen
  transport.listen = (name, options) => {
    listened.push({ name, options })
    return original_listen(name, options)
  }
  const notices = { ready: 0, status: [], log: [] }
  let live = null
  const running = run_audio({
    env: { DOMINUX_RUNTIME_DIR: '/run/dominux/session' },
    runtime: '/run/dominux/session',
    state: '/var/lib/dominux/state/audio',
    log: (message) => notices.log.push(message),
    listen: (name) => (name === 'pulse' ? 3 : 4),
    status: (text) => notices.status.push(text),
    ready: () => {
      notices.ready += 1
    },
    signal: controller.signal,
  }, {
    config: { latency_preset: 'low' },
    engine_mode: 'fake',
    cookie: COOKIE,
    uid: UID,
    server_cookie: 0x11223344,
    transport,
    on_service: (service) => {
      live = service
    },
  })
  for (let index = 0; index < 100 && live === null; index += 1) await sleep(1)
  assert.ok(live !== null)
  assert.equal(notices.ready, 1)
  assert.ok(notices.status[0].includes('pulse ready'))
  const pulse_listen = listened.find((entry) => entry.name === 'pulse')
  const pipewire_listen = listened.find((entry) => entry.name === 'pipewire')
  assert.equal(pulse_listen.options.fd, 3)
  assert.equal(pipewire_listen.options.fd, 4)
  assert.equal(pulse_listen.options.path, '/run/dominux/session/pulse/native')
  assert.equal(pipewire_listen.options.path, '/run/dominux/session/pipewire-0')
  const peer = make_peer(transport)
  peer.send_payload(encode_auth_request({ tag: 1, cookie: COOKIE, version: 35 }))
  let frames = []
  for (let index = 0; index < 100 && frames.length === 0; index += 1) {
    await sleep(5)
    frames = peer.receive()
  }
  assert.equal(frames.length, 1)
  assert.equal(open_packet(frames[0]).command, COMMAND_REPLY)
  controller.abort()
  assert.equal(await running, 0)
  assert.equal(live.stopped, true)
})

test('worker degrades cleanly without a shim and rejects invalid config with exit 2', async () => {
  const controller = new AbortController()
  const notices = { ready: 0, status: [] }
  let live = null
  const running = run_audio({
    env: {},
    runtime: '/run/dominux/session',
    log: () => {},
    status: (text) => notices.status.push(text),
    ready: () => {
      notices.ready += 1
    },
    signal: controller.signal,
  }, {
    config: {},
    engine_mode: 'fake',
    cookie: COOKIE,
    uid: UID,
    shim: new Error('no shim'),
    on_service: (service) => {
      live = service
      controller.abort()
    },
  })
  for (let index = 0; index < 100 && notices.ready === 0; index += 1) await sleep(1)
  assert.equal(await running, 0)
  assert.equal(notices.ready, 1)
  assert.ok(notices.status[0].includes('degraded'))
  assert.ok(live !== null)
  assert.equal(live.listeners.length, 0)
  assert.ok(live.stopped)

  const bad = await run_audio({
    env: {},
    runtime: '/run/dominux/session',
    log: () => {},
    signal: new AbortController().signal,
  }, {
    config: { sample_rate: 1 },
    cookie: COOKIE,
    uid: UID,
    transport: create_memory_transport(),
  }).then(() => null, (error) => error)
  assert.ok(bad instanceof Error)
  assert.equal(bad.exitCode, 2)

  const missing_fd = await run_audio({
    env: { LISTEN_FDS: '2' },
    runtime: '/run/dominux/session',
    log: () => {},
    listen: () => null,
    signal: new AbortController().signal,
  }, {
    config: {},
    cookie: COOKIE,
    uid: UID,
    transport: create_memory_transport(),
  }).then(() => null, (error) => error)
  assert.ok(missing_fd instanceof Error)
  assert.equal(missing_fd.exitCode, 2)
  assert.ok(missing_fd.message.includes('activation fd'))
})

test('worker creates or reads the pulse cookie file with injectable io', async () => {
  const files = new Map()
  const calls = []
  const io = {
    stat: async (path) => (files.has(path) ? { is_dir: false } : null),
    readFile: async (path) => files.get(path),
    writeFile: async (path, bytes) => {
      calls.push(['write', path, bytes.length])
      files.set(path, bytes)
      return true
    },
    mkdir: async (path) => {
      calls.push(['mkdir', path])
      return true
    },
    chmod: async (path, mode) => {
      calls.push(['chmod', path, mode])
      return true
    },
  }
  const run_once = async () => {
    const controller = new AbortController()
    const transport = create_memory_transport({ peer_uid: UID })
    let live = null
    const result = await run_audio({
      env: { HOME: '/home/tester', XDG_CONFIG_HOME: '', PULSE_COOKIE: '' },
      runtime: '/run/dominux/session',
      log: () => {},
      signal: controller.signal,
    }, {
      config: {},
      engine_mode: 'fake',
      uid: UID,
      transport,
      cookie_io: io,
      random: (count) => new Uint8Array(count).fill(9),
      on_service: (service) => {
        live = service
        controller.abort()
      },
    })
    return { result, live }
  }
  const first = await run_once()
  assert.equal(first.result, 0)
  assert.deepEqual(calls[0], ['mkdir', '/home/tester/.config/pulse'])
  assert.deepEqual(calls[1], ['write', '/home/tester/.config/pulse/cookie', 256])
  assert.deepEqual(calls[2], ['chmod', '/home/tester/.config/pulse/cookie', 0o600])
  assert.equal(first.live.auth_cookie[0], 9)
  calls.length = 0
  const second = await run_once()
  assert.equal(second.result, 0)
  assert.deepEqual(calls, [])
  assert.equal(second.live.auth_cookie.length, 256)
  assert.equal(second.live.auth_cookie[0], 9)
})

