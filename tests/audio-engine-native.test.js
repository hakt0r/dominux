// audio native engine — facade mapping, snapshot parsing, streams and error values.
import { assert, test } from 'test:runner'
import { DXA } from '../src/backend/audio.js'
import { connect_native, create_engine, engine_mode } from '../src/audio/engine.js'
import { create_native_engine } from '../src/audio/engine_native.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  SAMPLE_FLOAT32LE,
  SAMPLE_S16LE,
} from '../src/audio/pulse/constants.js'
import { fake_backend, initial_snapshot, shim_backed, started } from './audio-engine-native-helpers.js'
test('start passes native config, degrades on DXA_NO_LIB and stop closes the library', async () => {
  const no_lib = new Error('ALSA disabled')
  no_lib.code = DXA.NO_LIB
  const { engine, backend, started_result } = await started({
    config: {
      sample_rate: 44100,
      latency_preset: 'low',
      flat_volumes: true,
      suspend_timeout_ms: 250,
      protocols: { pulse: true, pipewire: true },
    },
    backend_options: { init_result: no_lib },
  })
  assert.equal(engine.kind, 'native')
  assert.ok(started_result instanceof Error)
  assert.equal(started_result.code, DXA.NO_LIB)
  const init_call = backend.state.calls.find((entry) => entry[0] === 'init')
  assert.deepEqual(JSON.parse(init_call[1]), {
    sample_rate: 44100,
    latency_preset: 'low',
    flat_volumes: true,
    suspend_timeout_ms: 250,
    mlock: false,
    pro_audio: false,
  })
  assert.equal(await engine.start({}), null)
  const snapshot = await engine.snapshot()
  assert.equal(snapshot.sink, 'alsa_output.hw_0_0')
  assert.equal(snapshot.alsa, false)
  assert.equal(snapshot.status, 'degraded: ALSA disabled')
  assert.equal(snapshot.error, 'ALSA disabled by DXA_NO_ALSA')
  assert.equal(await engine.stop(), null)
  assert.ok((await engine.sinks()) instanceof Error)
  assert.equal(backend.state.calls.filter((entry) => entry[0] === 'close').length, 1)
})
test('fatal init failure leaves the engine stopped and validates backend availability', async () => {
  const fatal = new Error('init failed')
  fatal.code = DXA.ERR
  const { engine, started_result } = await started({ backend_options: { init_result: fatal } })
  assert.ok(started_result instanceof Error)
  assert.equal(started_result.code, DXA.ERR)
  assert.ok((await engine.sinks()) instanceof Error)
  const missing = await create_native_engine({
    library: '/nonexistent/libdominux-audio.so.1',
    load: async () => {
      throw new Error('missing')
    },
    memory: {
      alloc: async () => 1,
      free: async () => null,
      read: async () => new Uint8Array(0),
      write: async () => null,
    },
  })
  assert.ok(missing instanceof Error)
})
test('snapshot normalization maps devices, levels, streams and parse errors', async () => {
  const { engine } = await started()
  const sinks = await engine.sinks()
  const sources = await engine.sources()
  assert.equal(sinks.length, 1)
  assert.equal(sources.length, 1)
  assert.equal(sinks[0].name, 'alsa_output.hw_0_0')
  assert.deepEqual(sinks[0].sample_spec, { format: SAMPLE_S16LE, channels: 2, rate: 48000 })
  assert.deepEqual(sinks[0].channel_map.positions, [CHANNEL_POSITION_FRONT_LEFT, CHANNEL_POSITION_FRONT_RIGHT])
  assert.deepEqual(sinks[0].volume, [0.5, 0.25])
  assert.equal(sinks[0].state, 3)
  assert.equal(sources[0].mute, true)
  assert.equal(sources[0].state, 1)
  const devices = await engine.devices()
  assert.equal(devices.length, 2)
  assert.equal(devices[0].formFactor, 'speaker')
  assert.equal(devices[1].formFactor, 'microphone')
  assert.equal(devices[0].profile, 1)
  assert.deepEqual(await engine.levels(), { sink: [0.25, 0.5], source: [0.75, 1] })
  const snapshot = await engine.snapshot()
  assert.equal(snapshot.sink, 'alsa_output.hw_0_0')
  assert.equal(snapshot.source, 'alsa_input.hw_0_0')
  assert.equal(snapshot.devices.length, 2)
  assert.deepEqual(snapshot.nodes.map((node) => node.class), ['Audio/Sink', 'Audio/Source'])
  assert.equal(snapshot.nodes[0].volume, 0.375)
  assert.equal(snapshot.version, 10)

  const base = fake_backend()
  const original_snapshot = base.snapshot
  let snapshot_calls = 0
  base.snapshot = async () => {
    snapshot_calls += 1
    return snapshot_calls <= 1 ? original_snapshot() : 'not json'
  }
  const bad = await create_native_engine({ backend: base })
  assert.equal(await bad.start({}), null)
  const invalid = await bad.snapshot()
  assert.ok(invalid instanceof Error)
  assert.match(invalid.message, /invalid native snapshot JSON/)
})
test('device control maps to native commands and validates arguments', async () => {
  const { engine, backend } = await started()
  assert.equal(await engine.set_default('alsa_output.hw_0_0', false), null)
  assert.ok((await engine.set_default('ghost', false)) instanceof Error)
  assert.equal(await engine.set_default('alsa_input.hw_0_0', true), null)
  assert.ok((await engine.set_default('ghost', true)) instanceof Error)
  assert.equal(await engine.set_default('@NONE@', false), null)
  assert.equal(await engine.set_volume(1, [0.125, 0.25], 2), null)
  assert.deepEqual((await engine.sinks())[0].volume, [0.125, 0.25])
  assert.equal(await engine.set_volume(1, 0.5), null)
  assert.deepEqual((await engine.sinks())[0].volume, [0.5, 0.5])
  assert.ok((await engine.set_volume(1, [Number.NaN, 1], 2)) instanceof Error)
  assert.ok((await engine.set_volume(1, [-1, 1], 2)) instanceof Error)
  assert.ok((await engine.set_volume(999, [1, 1], 2)) instanceof Error)
  assert.equal(await engine.set_mute(1, true), null)
  assert.equal((await engine.sinks())[0].mute, true)
  assert.ok((await engine.set_mute(999, true)) instanceof Error)
  assert.equal(await engine.set_profile(1, 2), null)
  assert.equal((await engine.devices())[0].profile, 2)
  assert.ok((await engine.set_profile(1, -1)) instanceof Error)
  assert.equal(await engine.set_port(1, 1, 3), null)
  assert.ok((await engine.set_port(1, 9, 3)) instanceof Error)
  assert.ok((await engine.set_port(1, 1, -1)) instanceof Error)
  assert.equal(await engine.suspend(1, true), null)
  assert.equal((await engine.sinks())[0].state, 1)
  assert.equal(await engine.set_default('', false), null)
  assert.equal((await engine.snapshot()).sink, '')
  assert.equal(await engine.rescan(), null)
  assert.equal(await engine.reconcile(), null)
  const names = backend.state.calls.map((entry) => entry[0])
  assert.ok(names.includes('set_profile'))
  assert.ok(names.includes('set_port'))
  assert.ok(names.includes('suspend'))
  assert.ok(names.includes('rescan'))
})
test('virtual endpoints accept defaults without calling the native backend', async () => {
  const { engine, backend } = await started()
  const added = await engine.add_endpoint('sink', { name: 'hw_null', description: 'Null Sink' })
  assert.ok(!(added instanceof Error), added?.message)
  assert.equal(await engine.set_default('hw_null', false), null)
  assert.equal((await engine.snapshot()).sink, 'hw_null')
  assert.equal(backend.state.calls.some((entry) => entry[0] === 'set_default'), false)
  assert.equal(await engine.set_default('@NONE@', false), null)
  assert.equal((await engine.snapshot()).sink, '')
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'set_default' && entry[1] === ''))
  const removed = await engine.remove_endpoint(added.id)
  assert.equal(removed, null)
})
test('streams validate, create, push, pull, attach memfd and destroy', async () => {
  const { engine, backend } = await started({
    backend_options: { pull_result: Uint8Array.from([1, 2, 3, 4]) },
  })
  assert.ok((await engine.stream_create({ direction: 'nope' })) instanceof Error)
  assert.ok((await engine.stream_create({ format: 99 })) instanceof Error)
  assert.ok((await engine.stream_create({ channels: 9 })) instanceof Error)
  assert.ok((await engine.stream_create({ rate: 1 })) instanceof Error)
  assert.ok((await engine.stream_create({ ring_frames: 999999 })) instanceof Error)
  assert.ok(
    (await engine.stream_create({
      direction: 'playback',
      format: SAMPLE_S16LE,
      channels: 2,
      rate: 48000,
      ring_frames: 4,
      target: 'alsa_output.hw_0_0',
      volume: [0.25, 0.5],
      mute: true,
      corked: true,
      name: 'Player',
      media: 'Song',
      app: 'Music',
      client: 3,
    })).id === 100,
  )
  const call = backend.state.calls.find((entry) => entry[0] === 'stream_new')
  assert.deepEqual(call, ['stream_new', 1, 1, 48000, 2, 4])
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'stream_set_target'))
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'stream_set_volume'))
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'stream_set_mute'))
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'stream_cork' && entry[2] === true))
  const status = await engine.stream_status(100)
  assert.equal(status.corked, true)
  assert.equal(status.target, 'alsa_output.hw_0_0')
  assert.deepEqual(status.volume, [0.25, 0.5])
  assert.equal(status.mute, true)
  assert.equal(status.name, 'Player')
  assert.equal(status.media, 'Song')
  assert.equal(status.app, 'Music')
  assert.equal(status.client, 3)
  const pushed = await engine.stream_push(100, new Uint8Array(12))
  assert.deepEqual(pushed, { accepted: 12, dropped: 0, overflow: false, queued_bytes: 12 })
  const push_call = backend.state.calls.find((entry) => entry[0] === 'stream_push')
  assert.equal(push_call[1], 100)
  assert.equal(push_call[2].length, 12)
  assert.equal(push_call[3], 3)
  assert.ok((await engine.stream_push(100, 'bad')) instanceof Error)
  assert.ok((await engine.stream_push(999, new Uint8Array(4))) instanceof Error)
  assert.equal(await engine.stream_cork(100, false), null)
  assert.equal((await engine.stream_status(100)).corked, false)
  assert.equal(await engine.stream_start(100), null)
  assert.equal(await engine.stream_flush(100), null)
  assert.equal(await engine.stream_drain(100), null)
  assert.equal(await engine.stream_set_target(100, 'alsa_input.hw_0_0'), null)
  assert.equal(await engine.stream_set_volume(100, [0.5, 0.5], 2), null)
  assert.deepEqual((await engine.stream_status(100)).volume, [0.5, 0.5])
  assert.equal(await engine.stream_set_mute(100, false), null)
  assert.equal(await engine.stream_latency(100), 21333)
  assert.equal(await engine.stream_position(100), 0)
  assert.equal(await engine.stream_attach_memfd(100, 7, 4096), null)
  assert.ok((await engine.stream_attach_memfd(100, -1, 4096)) instanceof Error)
  assert.ok((await engine.stream_attach_memfd(100, 7, 0)) instanceof Error)
  assert.equal(await engine.stream_destroy(100), null)
  assert.ok((await engine.stream_status(100)) instanceof Error)
  assert.ok((await engine.stream_flush(100)) instanceof Error)

  const record = await engine.stream_create({
    direction: 'record',
    format: SAMPLE_FLOAT32LE,
    channels: 1,
    rate: 44100,
    ring_frames: 8,
  })
  assert.equal(record.frame_size, 4)
  assert.deepEqual(await engine.stream_pull(record.id, 6), Uint8Array.from([1, 2, 3, 4]))
  const pull_call = backend.state.calls.find((entry) => entry[0] === 'stream_pull')
  assert.deepEqual(pull_call, ['stream_pull', record.id, 1, 4])
  assert.ok((await engine.stream_pull(record.id, -1)) instanceof Error)
  assert.ok((await engine.stream_pull(record.id, 0)) instanceof Uint8Array)
  const streams = await engine.streams()
  assert.equal(streams.length, 1)
  assert.equal(streams[0].direction, 'record')
  assert.equal(streams[0].format, SAMPLE_FLOAT32LE)
  const snapshot = await engine.snapshot()
  assert.ok(snapshot.nodes.some((node) => node.class === 'Stream/Input/Audio'))
})
test('stream create cleans up when applying options fails and errors stay values', async () => {
  const { engine, backend } = await started({ backend_options: { fail_target: true } })
  const failed = await engine.stream_create({ direction: 'playback', target: 'alsa_output.hw_0_0' })
  assert.ok(failed instanceof Error)
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'stream_destroy'))
  assert.equal((await engine.streams()).length, 0)

  const { engine: leaked, backend: leak_backend } = await started({
    backend_options: { push_error: new Error('push failed') },
  })
  const made = await leaked.stream_create({ direction: 'playback' })
  assert.ok((await leaked.stream_push(made.id, new Uint8Array(8))) instanceof Error)
  assert.equal(leak_backend.state.calls.filter((entry) => entry[0] === 'stream_push').length, 1)
})
test('events, dispatch, fd and engine selection fallback', async () => {
  const { engine } = await started()
  assert.equal(await engine.fd(), 9)
  const events = await engine.events(4)
  assert.equal(events.length, 1)
  assert.equal(events[0].id, 5)
  assert.equal(await engine.dispatch(0), 1)
  assert.equal(await engine.version(), 10)
  assert.equal(await engine.reconcile(), null)

  assert.equal(engine_mode({ get_env: (key) => (key === 'DOMINUX_AUDIO_ENGINE' ? 'fake' : null) }), 'fake')
  assert.equal(engine_mode({ get_env: () => null }), 'native')
  const forced_fake = await create_engine({
    prefer_native: true,
    get_env: (key) => (key === 'DOMINUX_AUDIO_ENGINE' ? 'fake' : null),
  })
  assert.equal(forced_fake.kind, 'fake')
  assert.ok(
    (await connect_native({
      get_env: (key) => (key === 'DOMINUX_AUDIO_ENGINE' ? 'fake' : null),
    })) instanceof Error,
  )

  const backend = fake_backend()
  const native = await create_engine({
    prefer_native: true,
    get_env: () => null,
    backend,
  })
  assert.equal(native.kind, 'native')
  assert.equal(await native.start({}), null)
  assert.equal(await native.stop(), null)

  const missing = await create_engine({
    prefer_native: true,
    get_env: () => null,
    library: '/nonexistent/libdominux-audio.so.1',
    load: async () => {
      throw new Error('missing')
    },
    memory: {
      alloc: async () => 1,
      free: async () => null,
      read: async () => new Uint8Array(0),
      write: async () => null,
    },
  })
  assert.equal(missing.kind, 'fake')
  const strict = await create_engine({
    prefer_native: true,
    fallback_fake: false,
    get_env: () => null,
    library: '/nonexistent/libdominux-audio.so.1',
    load: async () => {
      throw new Error('missing')
    },
    memory: {
      alloc: async () => 1,
      free: async () => null,
      read: async () => new Uint8Array(0),
      write: async () => null,
    },
  })
  assert.ok(strict instanceof Error)
})
test('native engine parses card metadata, maps canonical port directions and adds null endpoints', async () => {
  const snapshot = initial_snapshot()
  snapshot.xruns = 4
  snapshot.devices[0].profiles = [
    { index: 0, name: 'off', description: 'Off', available: 2 },
    { index: 1, name: 'analog-stereo', description: 'Analog Stereo', available: 2 },
  ]
  snapshot.devices[0].ports = [
    { index: 0, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
    { index: 2, direction: 0, device: 0, name: '[In] Mic', description: 'Mic', available: 2, active: true },
  ]
  const backend = fake_backend({ snapshot })
  const engine = await create_native_engine({ backend })
  assert.equal(await engine.start({}), null)
  const devices = await engine.devices()
  assert.equal(devices[0].profiles.length, 2)
  assert.deepEqual(devices[0].ports.map((port) => port.name), ['[Out] Speaker', '[In] Mic'])
  assert.deepEqual(devices[0].ports.map((port) => port.direction), [1, 0])
  assert.equal((await engine.snapshot()).xruns, 4)
  assert.equal(await engine.set_port(1, 0, 2), null)
  const port_call = backend.state.calls.filter((entry) => entry[0] === 'set_port').at(-1)
  assert.deepEqual(port_call, ['set_port', 1, DXA.DIRECTION_CAPTURE, 2])
  assert.equal(await engine.set_port(1, 1, 0), null)
  assert.equal(backend.state.calls.filter((entry) => entry[0] === 'set_port').at(-1)[2], DXA.DIRECTION_PLAYBACK)
  assert.ok((await engine.set_port(1, 9, 0)) instanceof Error)

  const added = await engine.add_endpoint('sink', {
    name: 'nullout',
    description: 'Null Output',
    sample_spec: { format: SAMPLE_S16LE, channels: 2, rate: 44100 },
  })
  assert.ok(!(added instanceof Error))
  assert.ok((await engine.sinks()).some((entry) => entry.name === 'nullout'))
  assert.ok((await engine.snapshot()).nodes.some((node) => node.name === 'nullout'))
  assert.equal(await engine.set_volume(added.id, [0.5, 0.5], 2), null)
  assert.deepEqual((await engine.sinks()).find((entry) => entry.name === 'nullout').volume, [0.5, 0.5])
  assert.ok((await engine.add_endpoint('sink', { name: 'nullout' })) instanceof Error)
  assert.equal(await engine.remove_endpoint(added.id), null)
  assert.ok(!(await engine.sinks()).some((entry) => entry.name === 'nullout'))
  assert.ok((await engine.remove_endpoint(added.id)) instanceof Error)

  const made = await engine.stream_create({ direction: 'playback', ring_frames: 4 })
  assert.equal(await engine.stream_buffer_attr(made.id, { maxlength: 4096 }), null)
  assert.equal((await engine.stream_status(made.id)).capacity_bytes, 4096)
  assert.ok((await engine.stream_buffer_attr(made.id, { maxlength: 0 })) instanceof Error)
  await engine.stop()
})
