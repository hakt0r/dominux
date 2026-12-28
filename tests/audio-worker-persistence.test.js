// audio worker — persistent default/volume state load, apply and save.

import { assert, test } from 'test:runner'
import { run_audio } from '../src/subsystems/audio/index.js'
import {
  apply_persisted_state,
  collect_persisted_state,
  load_persisted_state,
  persisted_state_path,
} from '../src/audio/persistence.js'
import { create_service } from '../src/audio/service.js'
import { create_fake_engine } from '../src/audio/engine.js'
import { create_memory_transport } from '../src/audio/transport.js'
import { parse_state, serialize_state, state_path } from '../src/audio/state.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const UID = 1000
const RUNTIME = '/run/dominux/session'
const STATE_ROOT = '/tmp/dominux-audio-persist'
const SINK = 'alsa_output.dummy.analog-stereo'
const SOURCE = 'alsa_input.dummy.analog-stereo'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const fake_io = (files = new Map()) => {
  const calls = []
  return {
    files,
    calls,
    suffix: () => 'fixed',
    stat: async (path) => {
      calls.push(['stat', path])
      return files.has(path) ? { is_dir: false } : null
    },
    readFile: async (path) => {
      calls.push(['read', path])
      if (!files.has(path)) throw new Error('ENOENT')
      return files.get(path)
    },
    writeFile: async (path, text) => {
      calls.push(['write', path])
      files.set(path, text)
      return true
    },
    mkdir: async (path) => {
      calls.push(['mkdir', path])
      return true
    },
    rename: async (from, to) => {
      calls.push(['rename', from, to])
      files.set(to, files.get(from))
      files.delete(from)
      return true
    },
    remove: async (path) => {
      calls.push(['remove', path])
      files.delete(path)
      return true
    },
  }
}

const persisted = (overrides = {}) => ({
  version: 1,
  default_sink: SINK,
  default_source: SOURCE,
  sinks: {
    [SINK]: { volume: { channels: 2, values: [0x4000, 0x4000] }, mute: true },
  },
  sources: {
    [SOURCE]: { volume: { channels: 2, values: [0x8000, 0x8000] }, mute: false },
  },
  streams: {},
  ...overrides,
})

const run_worker = async (options = {}) => {
  const controller = new AbortController()
  const transport = create_memory_transport({ peer_uid: UID })
  const notices = { ready: 0, status: [], log: [] }
  let live = null
  const running = run_audio({
    env: { DOMINUX_RUNTIME_DIR: RUNTIME },
    runtime: RUNTIME,
    state: STATE_ROOT,
    log: (message) => notices.log.push(message),
    listen: (name) => (name === 'pulse' ? 3 : 4),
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
    server_cookie: 0x11223344,
    transport,
    state_io: options.state_io,
    persistence: options.persistence,
    on_service: async (service) => {
      live = service
      if (typeof options.on_service === 'function') await options.on_service(service)
      controller.abort()
    },
  }).then((code) => ({ ok: true, code }), (error) => ({ ok: false, error }))
  for (let index = 0; index < 200 && live === null; index += 1) await sleep(1)
  const result = await running
  return { notices, result, service: live }
}

test('persistence path helpers resolve explicit and root paths', () => {
  assert.equal(persisted_state_path({ state_path: '/x/state.json' }, {}), '/x/state.json')
  assert.equal(persisted_state_path({ state_root: '/tmp/root' }, {}), state_path('/tmp/root'))
  assert.equal(persisted_state_path({}, { state: '/var/lib/audio' }), '/var/lib/audio/state.json')
  assert.equal(persisted_state_path({}, {}), null)
})

test('worker loads, applies and saves persisted defaults, volumes and mute', async () => {
  const io = fake_io()
  const path = state_path(STATE_ROOT)
  const text = serialize_state(persisted()).text
  io.files.set(path, text)
  const snapshots = []
  const worker = await run_worker({
    state_io: io,
    on_service: async (service) => {
      snapshots.push({
        default_sink: service.state.server.default_sink,
        default_source: service.state.server.default_source,
        sink_volume: [...service.state.sinks.values()][0].volume,
        sink_mute: [...service.state.sinks.values()][0].mute,
        engine_volume: service.engine.sinks()[0].volume,
        engine_source_volume: service.engine.sources()[0].volume,
        engine_mute: service.engine.sinks()[0].mute,
        dirty: service.state_dirty,
      })
      const muted = await service.control({ op: 'set_mute', kind: 'sink', name: SINK, mute: false })
      assert.equal(muted.ok, true)
      const applied = await service.control({
        op: 'set_volume',
        kind: 'source',
        name: SOURCE,
        cvolume: { channels: 2, values: [0x1000, 0x1000] },
      })
      assert.equal(applied.ok, true)
    },
  })
  assert.equal(worker.result.ok, true)
  assert.equal(worker.result.code, 0)
  assert.equal(worker.notices.ready, 1)
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].default_sink, SINK)
  assert.equal(snapshots[0].default_source, SOURCE)
  assert.deepEqual(snapshots[0].sink_volume, { channels: 2, values: [0x4000, 0x4000] })
  assert.equal(snapshots[0].sink_mute, true)
  assert.deepEqual(snapshots[0].engine_volume, [0.015625, 0.015625])
  assert.deepEqual(snapshots[0].engine_source_volume, [0.125, 0.125])
  assert.equal(snapshots[0].engine_mute, true)
  assert.equal(snapshots[0].dirty, true)
  assert.ok(io.calls.some((entry) => entry[0] === 'write' && entry[1].includes('.tmp-')))
  const saved = parse_state(io.files.get(path))
  assert.ok(saved.ok)
  assert.equal(saved.state.default_sink, SINK)
  assert.equal(saved.state.default_source, SOURCE)
  assert.equal(saved.state.sinks[SINK].mute, false)
  assert.deepEqual(saved.state.sinks[SINK].volume, { channels: 2, values: [0x4000, 0x4000] })
  assert.deepEqual(saved.state.sources[SOURCE].volume, { channels: 2, values: [0x1000, 0x1000] })
})

test('worker skips saving when no state existed and nothing changed', async () => {
  const io = fake_io()
  const worker = await run_worker({ state_io: io })
  assert.equal(worker.result.ok, true)
  assert.equal(worker.service.state_dirty, false)
  assert.equal(io.calls.filter((entry) => entry[0] === 'write').length, 0)
  assert.equal(io.files.size, 0)
})

test('invalid persisted state is logged and ignored without failing readiness', async () => {
  const io = fake_io()
  io.files.set(state_path(STATE_ROOT), '{broken')
  const worker = await run_worker({ state_io: io })
  assert.equal(worker.result.ok, true)
  assert.equal(worker.notices.ready, 1)
  assert.ok(worker.notices.log.some((line) => line.includes('persistent state ignored')))
  assert.equal(worker.service.state.server.default_sink, SINK)
  assert.equal(io.calls.filter((entry) => entry[0] === 'write').length, 0)
})

test('persisted state helpers skip unknown endpoints and collect current state', async () => {
  const service = await create_service({
    config: {},
    engine: create_fake_engine(),
    transport: create_memory_transport(),
    cookie: COOKIE,
    uid: UID,
    env: { USER: 'tester', HOSTNAME: 'host' },
  })
  assert.ok(!(service instanceof Error), service?.message)
  const logs = []
  await apply_persisted_state(service, {
    version: 1,
    default_sink: 'ghost-sink',
    default_source: 'ghost-source',
    sinks: { 'ghost-sink': { volume: null, mute: true } },
    sources: {},
    streams: {},
  }, (line) => logs.push(line))
  assert.equal(service.state.server.default_sink, SINK)
  assert.deepEqual(logs, [])
  const collected = collect_persisted_state(service)
  assert.equal(collected.version, 1)
  assert.equal(collected.default_sink, SINK)
  assert.equal(collected.default_source, SOURCE)
  assert.equal(Object.keys(collected.sinks).length, 1)
  assert.equal(Object.keys(collected.sources).length, 1)
  assert.equal(collected.sources[SOURCE].mute, false)
  assert.deepEqual(collected.streams, {})
  const missing = await load_persisted_state({ state_io: fake_io() }, { state: STATE_ROOT }, () => {})
  assert.equal(missing.loaded, false)
  assert.equal(missing.path, state_path(STATE_ROOT))
  await service.stop()
})
