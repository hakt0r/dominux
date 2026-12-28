// audio worker — control socket JSON-lines interface, readiness and shutdown.

import { test, assert } from 'test:runner'
import { run_audio } from '../src/subsystems/audio/index.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { control_socket_path } from '../src/audio/control.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const RUNTIME = '/run/dominux/session'
const SINK = 'alsa_output.dummy.analog-stereo'
const SOURCE = 'alsa_input.dummy.analog-stereo'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const start_worker = async (options = {}) => {
  const controller = new AbortController()
  const transport = options.transport ?? create_memory_transport({ peer_uid: UID })
  const notices = { ready: 0, status: [], log: [] }
  let live = null
  const raw_mode = options.default_engine_mode === true
    ? undefined
    : (options.engine_mode ?? 'fake')
  const running = run_audio({
    env: { DOMINUX_RUNTIME_DIR: RUNTIME, ...(options.env ?? {}) },
    runtime: RUNTIME,
    state: '/var/lib/dominux/state/audio',
    log: (message) => notices.log.push(message),
    listen: (name) => (name === 'pulse' ? 3 : 4),
    status: (text) => notices.status.push(text),
    ready: () => {
      notices.ready += 1
    },
    signal: controller.signal,
  }, {
    config: options.config ?? {},
    ...(raw_mode === undefined ? {} : { engine_mode: raw_mode }),
    cookie: COOKIE,
    uid: UID,
    server_cookie: 0x11223344,
    transport,
    persistence: options.persistence ?? false,
    ...(options.deps ?? {}),
    on_service: (service) => {
      live = service
      options.on_service?.(service, notices)
    },
  }).then((code) => ({ ok: true, code }), (error) => ({ ok: false, error }))
  for (let index = 0; index < 200 && live === null; index += 1) await sleep(1)
  return { controller, transport, notices, running, service: live }
}

const write_lines = (transport, conn, values) => {
  const text = values.map((value) => (typeof value === 'string' ? value : JSON.stringify(value))).join('\n')
  const failure = transport.client_write(conn, encoder.encode(`${text}\n`))
  assert.equal(failure, null)
}

const read_text = (transport, conn) => {
  let text = ''
  for (;;) {
    const chunk = transport.client_receive(conn, 1 << 20)
    if (chunk === null) break
    if (chunk.bytes.length > 0) text += decoder.decode(chunk.bytes)
    if (chunk.eof) break
  }
  return text
}

const read_responses = (transport, conn) =>
  read_text(transport, conn)
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line))

test('worker readiness waits for listeners and the engine, exposes control path', async () => {
  const ready_at_on_service = []
  const started = await start_worker({
    on_service: (service, notices) => {
      ready_at_on_service.push({
        ready: notices.ready,
        listeners: service.listeners.map((entry) => entry.name),
        control_listeners: service.control_socket.listeners.length,
        control_path: service.control_socket.listeners[0]?.path ?? null,
        engine_kind: service.engine.kind,
        started: service.engine.start !== undefined,
      })
    },
  })
  assert.ok(started.service !== null)
  assert.equal(started.notices.ready, 1)
  assert.deepEqual(ready_at_on_service, [{
    ready: 0,
    listeners: ['pulse', 'pipewire'],
    control_listeners: 1,
    control_path: `${RUNTIME}/audio/control`,
    engine_kind: 'fake',
    started: true,
  }])
  assert.equal(control_socket_path(RUNTIME), `${RUNTIME}/audio/control`)
  assert.equal(control_socket_path('/run/dominux/session/'), `${RUNTIME}/audio/control`)
  assert.ok(control_socket_path('') instanceof Error)
  started.controller.abort()
  const result = await started.running
  assert.equal(result.ok, true)
  assert.equal(result.code, 0)
  assert.equal(started.service.stopped, true)
  assert.equal(started.service.control_socket.listeners.length, 0)
  assert.equal(started.service.control_socket.connections.length, 0)
})

test('control socket answers snapshot, levels, devices and mutations line by line', async () => {
  const started = await start_worker()
  assert.ok(started.service !== null)
  const conn = started.transport.connect('control', { peer_uid: UID })
  assert.ok(!(conn instanceof Error))
  write_lines(started.transport, conn, [
    { op: 'snapshot' },
    { op: 'levels' },
    { op: 'devices' },
    { op: 'set_volume', kind: 'sink', name: SINK, percent: 50 },
    { op: 'set_mute', kind: 'sink', name: SINK, mute: true },
    { op: 'set_default', name: SOURCE, source: true },
  ])
  await started.service.tick()
  const responses = read_responses(started.transport, conn)
  assert.equal(responses.length, 6)
  assert.equal(responses[0].ok, true)
  assert.equal(responses[0].state.sink, SINK)
  assert.equal(responses[0].state.nodes.length, 2)
  assert.equal(responses[1].ok, true)
  assert.deepEqual(responses[1].levels, { sink: [0, 0], source: [0, 0] })
  assert.equal(responses[2].ok, true)
  assert.equal(responses[2].devices.length, 1)
  assert.equal(responses[3].ok, true)
  assert.equal(responses[3].state.nodes[0].volume, 0.125)
  assert.equal(responses[4].ok, true)
  assert.equal(responses[4].state.nodes[0].mute, true)
  assert.equal(responses[5].ok, true)
  assert.equal(responses[5].state.source, SOURCE)
  assert.deepEqual(started.service.engine.sinks()[0].volume, [0.125, 0.125])
  assert.equal(started.service.engine.sinks()[0].mute, true)
  assert.equal(started.service.state_dirty, true)
  started.transport.client_close(conn)
  await started.service.tick()
  assert.equal(started.service.control_socket.connections.length, 0)
  started.controller.abort()
  assert.equal((await started.running).code, 0)
})

test('worker falls back to fake when the audio library is missing and env forces fake', async () => {
  const memory = {
    alloc: async () => 1,
    free: async () => null,
    read: async () => new Uint8Array(0),
    write: async () => null,
  }
  const missing = await start_worker({
    engine_mode: 'native',
    deps: {
      engine_options: {
        get_env: () => null,
        library: '/nonexistent/libdominux-audio.so.1',
        load: async () => {
          throw new Error('missing')
        },
        memory,
      },
    },
  })
  assert.ok(missing.service !== null)
  assert.equal(missing.service.engine.kind, 'fake')
  assert.equal(missing.notices.ready, 1)
  missing.controller.abort()
  assert.equal((await missing.running).code, 0)

  let loads = 0
  const forced = await start_worker({
    default_engine_mode: true,
    env: { DOMINUX_AUDIO_ENGINE: 'fake' },
    deps: {
      engine_options: {
        get_env: (key) => (key === 'DOMINUX_AUDIO_ENGINE' ? 'fake' : null),
        library: '/nonexistent/libdominux-audio.so.1',
        load: async () => {
          loads += 1
          throw new Error('should not load')
        },
        memory,
      },
    },
  })
  assert.ok(forced.service !== null)
  assert.equal(forced.service.engine.kind, 'fake')
  assert.equal(loads, 0)
  assert.equal(forced.notices.ready, 1)
  forced.controller.abort()
  assert.equal((await forced.running).code, 0)
})

test('control socket reports malformed JSON and unknown ops and survives clients', async () => {
  const started = await start_worker()
  const conn = started.transport.connect('control', { peer_uid: UID })
  write_lines(started.transport, conn, ['{nope', { op: 'bogus' }])
  await started.service.tick()
  const bad = read_responses(started.transport, conn)
  assert.equal(bad.length, 2)
  assert.equal(bad[0].ok, false)
  assert.ok(bad[0].error.includes('invalid control JSON'))
  assert.equal(bad[1].ok, false)
  assert.ok(bad[1].error.includes('unknown control op'))
  write_lines(started.transport, conn, [{ op: 'snapshot' }])
  await started.service.tick()
  const good = read_responses(started.transport, conn)
  assert.equal(good.length, 1)
  assert.equal(good[0].ok, true)
  started.transport.client_close(conn)
  await started.service.tick()
  assert.equal(started.service.control_socket.connections.length, 0)
  started.controller.abort()
  assert.equal((await started.running).code, 0)
})
