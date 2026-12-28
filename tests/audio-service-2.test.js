import { assert, test } from 'test:runner'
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
import {
  authenticate,
  build_playback,
  call,
  control,
  COOKIE,
  make_peer,
  MAX_U32,
  NORM_VOLUME,
  open_packet,
  setup,
  sleep,
  SPEC,
  STEREO,
  str,
  take,
  the_error,
  u32,
  UID,
} from './audio-service-helpers.js'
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
