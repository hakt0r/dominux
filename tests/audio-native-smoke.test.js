// audio native smoke — real libdominux-audio.so.1 through the dxa_* adapter.

import { test, assert } from 'test:runner'
import { resolve_path } from '../src/backend/native.js'
import { run_audio } from '../src/subsystems/audio/index.js'
import { create_memory_transport } from '../src/audio/transport.js'
import {
  AUDIO_ALIASES,
  AUDIO_ENV,
  AUDIO_LIBRARY,
  DXA,
  open_audio_backend,
} from '../src/backend/audio.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const RUNTIME = '/run/dominux/session'
const encoder = new TextEncoder()
const decoder = new TextDecoder()

test('real libdominux-audio ABI drives init, snapshot, levels and streams', async () => {
  const path = await resolve_path(AUDIO_LIBRARY, {
    env: AUDIO_ENV,
    aliases: AUDIO_ALIASES,
    dirs: ['native', 'projects/dominux/native'],
    get_env: () => null,
  })
  if (path === null) return
  const backend = await open_audio_backend()
  assert.ok(!(backend instanceof Error), backend?.message)
  try {
    assert.equal(await backend.abi(), DXA.ABI_VERSION)
    const init = await backend.init(JSON.stringify({
      sample_rate: 44100,
      latency_preset: 'low',
      flat_volumes: false,
      suspend_timeout_ms: 100,
    }))
    if (init instanceof Error) {
      assert.equal(init.code, DXA.NO_LIB)
      assert.ok((await backend.error()).length > 0)
    } else {
      assert.equal(init, null)
    }
    const raw = await backend.snapshot()
    assert.equal(typeof raw, 'string')
    const snapshot = JSON.parse(raw)
    assert.equal(snapshot.abi, 1)
    assert.equal(snapshot.config.sample_rate, 44100)
    assert.equal(snapshot.config.latency_preset, 'low')
    assert.equal(snapshot.config.suspend_timeout_ms, 100)
    assert.ok(Array.isArray(snapshot.devices))
    assert.ok(Array.isArray(snapshot.levels))
    assert.equal(snapshot.levels.length, 4)
    assert.equal(typeof snapshot.xruns, 'number')
    for (const device of snapshot.devices) {
      assert.ok(Array.isArray(device.profiles))
      assert.ok(Array.isArray(device.ports))
      assert.equal(device.profiles.length >= 2, true)
    }
    assert.equal(await backend.snapshot(), null)

    assert.equal(await backend.set_default('', false), null)
    assert.equal(await backend.set_default('', true), null)
    assert.ok(Array.isArray(await backend.events(16)))

    const id = await backend.stream_new(DXA.DIRECTION_PLAYBACK, DXA.FORMAT_FLOAT32LE, 48000, 2, 256)
    assert.ok(Number.isInteger(id) && id >= 1, 'stream id allocated')
    assert.ok((await backend.stream_attach_memfd(id, -1, 4096)) instanceof Error)
    assert.equal(await backend.stream_set_target(id, ''), null)
    assert.equal(await backend.stream_set_volume(id, [0.5, 0.5], 2), null)
    assert.equal(await backend.stream_set_mute(id, true), null)
    assert.equal(await backend.stream_set_mute(id, false), null)
    const frames = 32
    const pushed = await backend.stream_push(id, new Uint8Array(frames * 2 * 4), frames)
    assert.equal(typeof pushed, 'number')
    assert.ok(pushed >= 0 && pushed <= frames)
    assert.equal(await backend.stream_start(id), null)
    await sleep(40)
    assert.equal(await backend.stream_cork(id, true), null)
    const latency = await backend.stream_latency(id)
    assert.ok(typeof latency === 'number' && latency >= 0)
    const position = await backend.stream_position(id)
    assert.ok(typeof position === 'number' && position >= 0)
    const levels = await backend.levels()
    assert.ok(levels === null || (Array.isArray(levels) && levels.length === 4))
    assert.equal(await backend.stream_flush(id), null)
    assert.equal(await backend.stream_drain(id), null)
    assert.equal(await backend.stream_destroy(id), null)
    const missing = await backend.stream_latency(id)
    assert.ok(missing instanceof Error)
    assert.equal(missing.code, DXA.NOT_FOUND)

    const record_id = await backend.stream_new(DXA.DIRECTION_CAPTURE, DXA.FORMAT_S16LE, 48000, 1, 128)
    assert.ok(Number.isInteger(record_id) && record_id >= 1)
    assert.equal(await backend.stream_start(record_id), null)
    await sleep(40)
    const captured = await backend.stream_pull(record_id, 32, 2)
    assert.ok(captured instanceof Uint8Array)
    assert.equal(captured.length % 2, 0)
    assert.ok(captured.length > 0)
    const record_latency = await backend.stream_latency(record_id)
    assert.ok(typeof record_latency === 'number' && record_latency >= 0)
    const record_position = await backend.stream_position(record_id)
    assert.ok(typeof record_position === 'number' && record_position >= 0)
    assert.equal(await backend.stream_cork(record_id, true), null)
    assert.equal(await backend.stream_destroy(record_id), null)
    const profiles_device = snapshot.devices[0] ?? null
    if (profiles_device !== null) {
      assert.equal(await backend.set_profile(profiles_device.id, 0), null)
      assert.equal(await backend.set_profile(profiles_device.id, 1), null)
      assert.equal(await backend.set_port(profiles_device.id, profiles_device.direction, 0), null)
      assert.ok((await backend.set_profile(profiles_device.id, 99)) instanceof Error)
    }
    assert.ok((await backend.stream_new(1, 99, 48000, 2, 256)) instanceof Error)
    await sleep(20)
    const events = await backend.events(64)
    assert.ok(Array.isArray(events))
    for (const event of events) {
      assert.equal(typeof event.kind, 'number')
      assert.equal(typeof event.id, 'number')
      assert.equal(typeof event.a, 'number')
      assert.equal(typeof event.b, 'number')
    }
    assert.equal(typeof (await backend.event_fd()), 'number')
    assert.equal(await backend.rescan(), null)
    assert.equal(await backend.reconcile(), null)
  } finally {
    await backend.close()
    await backend.unload()
  }
})

test('worker boots with the real native engine and answers control snapshots', async () => {
  const path = await resolve_path(AUDIO_LIBRARY, {
    env: AUDIO_ENV,
    aliases: AUDIO_ALIASES,
    dirs: ['native', 'projects/dominux/native'],
    get_env: () => null,
  })
  if (path === null) return
  const controller = new AbortController()
  const transport = create_memory_transport({ peer_uid: UID })
  const notices = { ready: 0, status: [], log: [] }
  let live = null
  const running = run_audio({
    env: { DOMINUX_RUNTIME_DIR: RUNTIME },
    runtime: RUNTIME,
    state: '/tmp/dominux-audio-smoke',
    log: (message) => notices.log.push(message),
    listen: (name) => (name === 'pulse' ? 3 : 4),
    status: (text) => notices.status.push(text),
    ready: () => {
      notices.ready += 1
    },
    signal: controller.signal,
  }, {
    config: { latency_preset: 'low' },
    engine_mode: 'native',
    cookie: COOKIE,
    uid: UID,
    server_cookie: 0x11223344,
    transport,
    persistence: false,
    on_service: (service) => {
      live = service
    },
  }).then((code) => ({ ok: true, code }), (error) => ({ ok: false, error }))
  for (let index = 0; index < 300 && live === null; index += 1) await sleep(1)
  assert.ok(live !== null)
  assert.equal(live.engine.kind, 'native')
  assert.equal(notices.ready, 1)
  assert.equal(live.control_socket.listeners.length, 1)
  const conn = transport.connect('control', { peer_uid: UID })
  assert.ok(!(conn instanceof Error))
  transport.client_write(conn, encoder.encode('{"op":"snapshot"}\n'))
  await live.tick()
  let text = ''
  for (;;) {
    const chunk = transport.client_receive(conn, 1 << 20)
    if (chunk === null) break
    if (chunk.bytes.length > 0) text += decoder.decode(chunk.bytes)
  }
  const response = JSON.parse(text.trim())
  assert.equal(response.ok, true)
  assert.equal(typeof response.state.sink, 'string')
  assert.ok(Array.isArray(response.state.nodes))
  assert.ok(Array.isArray(response.state.devices))
  assert.ok(response.state.levels !== null)
  controller.abort()
  const result = await running
  assert.equal(result.ok, true)
  assert.equal(result.code, 0)
})
