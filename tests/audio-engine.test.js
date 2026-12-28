// audio engine — fake dxa_* facade, streams, volume/mute, shm and snapshot.

import { assert, test } from 'test:runner'
import { connect_native, create_engine, create_fake_engine } from '../src/audio/engine.js'
import { SAMPLE_FLOAT32LE, SAMPLE_S16LE } from '../src/audio/pulse/constants.js'

const spec = (format, channels, rate) => ({ format, channels, rate })

test('fake engine exposes default devices, endpoints and snapshot shape', async () => {
  const engine = create_fake_engine({ levels: { sink: [0.25, 0.5], source: [0.75, 1] } })
  assert.equal(engine.kind, 'fake')
  assert.equal(engine.start(), null)
  const sinks = engine.sinks()
  const sources = engine.sources()
  assert.equal(sinks.length, 1)
  assert.equal(sources.length, 1)
  assert.equal(sinks[0].name, 'alsa_output.dummy.analog-stereo')
  assert.equal(sources[0].name, 'alsa_input.dummy.analog-stereo')
  assert.equal(engine.devices().length, 1)
  assert.deepEqual(engine.levels(), { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(engine.fd(), -1)
  assert.equal(engine.dispatch(), 0)
  const snapshot = engine.snapshot()
  assert.equal(snapshot.sink, sinks[0].name)
  assert.equal(snapshot.source, sources[0].name)
  assert.equal(snapshot.devices.length, 1)
  assert.equal(snapshot.nodes.length, 2)
  assert.deepEqual(snapshot.nodes.map((node) => node.class), ['Audio/Sink', 'Audio/Source'])
  assert.equal(snapshot.nodes[0].volume, 1)
  const version = engine.version()
  engine.set_mute(0, true)
  assert.equal(engine.version() > version, true)
})

test('fake engine volume, mute, defaults, profile and port are errors as values', async () => {
  const devices = [{
    id: 10,
    name: 'card',
    description: 'Card',
    profile: 1,
    profiles: [{ index: 0, name: 'off', description: 'Off', available: 2 }],
    ports: [{
      index: 3,
      direction: 1,
      device: 0,
      name: '[Out] Speaker',
      description: 'Speaker',
      available: 2,
      active: true,
    }],
  }]
  const engine = create_fake_engine({ devices })
  assert.equal(engine.set_volume(0, [0.25, 0.5]), null)
  assert.deepEqual(engine.sinks()[0].volume, [0.25, 0.5])
  assert.equal(engine.set_mute(0, true), null)
  assert.equal(engine.sinks()[0].mute, true)
  assert.equal(engine.set_default('alsa_output.dummy.analog-stereo', false), null)
  assert.ok(engine.set_default('ghost', false) instanceof Error)
  assert.ok(engine.set_volume(999, 1) instanceof Error)
  assert.ok(engine.set_mute(999, true) instanceof Error)
  assert.equal(engine.set_profile(10, 0), null)
  assert.equal(engine.devices()[0].profile, 0)
  assert.ok(engine.set_profile(10, 9) instanceof Error)
  assert.ok(engine.set_profile(99, 0) instanceof Error)
  assert.equal(engine.set_port(10, 1, 3), null)
  assert.ok(engine.set_port(10, 1, 8) instanceof Error)
  assert.equal(engine.suspend(0, true), null)
  assert.equal(engine.sinks()[0].state, 1)
})

test('playback streams push, queue, overflow, advance and report latency', async () => {
  const engine = create_fake_engine()
  const made = engine.stream_create({
    direction: 'playback',
    format: SAMPLE_S16LE,
    channels: 2,
    rate: 48000,
    ring_frames: 4,
    latency: 1000,
  })
  assert.ok(!(made instanceof Error))
  assert.equal(made.frame_size, 4)
  assert.equal(made.capacity_bytes, 16)
  const pushed = engine.stream_push(made.id, new Uint8Array(12))
  assert.deepEqual(pushed, { accepted: 12, dropped: 0, overflow: false, queued_bytes: 12 })
  const over = engine.stream_push(made.id, new Uint8Array(8))
  assert.equal(over.accepted, 4)
  assert.equal(over.dropped, 4)
  assert.equal(over.overflow, true)
  assert.equal(engine.stream_latency(made.id), 1000 + Math.round((4 * 1_000_000) / 48000))
  assert.equal(engine.stream_position(made.id), 0)
  const first = engine.advance(made.id, 2)
  assert.equal(first.consumed_frames, 2)
  assert.equal(first.underrun, false)
  assert.equal(first.queued_bytes, 8)
  const second = engine.advance(made.id, 5)
  assert.equal(second.consumed_frames, 2)
  assert.equal(second.underrun, true)
  assert.equal(second.queued_bytes, 0)
  assert.equal(engine.stream_position(made.id), 4)
  assert.equal(engine.stream_push(made.id, new Uint8Array(4)).accepted, 4)
  assert.equal(engine.stream_flush(made.id), null)
  assert.equal(engine.stream_status(made.id).queued_bytes, 0)
  assert.equal(engine.stream_cork(made.id, true), null)
  assert.equal(engine.stream_status(made.id).corked, true)
  assert.equal(engine.stream_destroy(made.id), null)
  assert.ok(engine.stream_flush(made.id) instanceof Error)
})

test('record streams pull queued data or silence and stream volume/mute apply', async () => {
  const engine = create_fake_engine({ next_stream_id: 200 })
  const made = engine.stream_create({
    direction: 'record',
    format: SAMPLE_S16LE,
    channels: 1,
    rate: 8000,
    ring_frames: 8,
    latency: 0,
  })
  assert.equal(made.id, 200)
  assert.equal(made.frame_size, 2)
  assert.deepEqual(engine.stream_pull(made.id, 6), new Uint8Array(6))
  assert.equal(engine.stream_push(made.id, Uint8Array.from([1, 2, 3, 4])).accepted, 4)
  assert.deepEqual(engine.stream_pull(made.id, 3), Uint8Array.from([1, 2]))
  assert.deepEqual(engine.stream_pull(made.id, 4), Uint8Array.from([3, 4]))
  assert.ok(engine.stream_pull(made.id, -1) instanceof Error)
  assert.equal(engine.set_volume(made.id, [0.25], 1), null)
  assert.deepEqual(engine.stream_status(made.id).volume, [0.25])
  assert.equal(engine.set_mute(made.id, true), null)
  assert.equal(engine.stream_status(made.id).mute, true)
  assert.ok(engine.stream_create({ format: 99, channels: 2, rate: 48000 }) instanceof Error)
  assert.ok(engine.stream_push(made.id, 'nope') instanceof Error)
})

test('memfd shm pools feed playback streams and validate bounds', async () => {
  const engine = create_fake_engine()
  const made = engine.stream_create({ direction: 'playback', format: SAMPLE_FLOAT32LE, channels: 1, rate: 48000 })
  const pool = engine.create_shm(16)
  pool.buffer.set(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]), 4)
  const result = engine.stream_push_shm(made.id, { block_id: 1, shm_id: pool.shm_id, index: 4, length: 8 })
  assert.equal(result.accepted, 8)
  assert.equal(engine.stream_status(made.id).queued_bytes, 8)
  assert.ok(engine.stream_push_shm(made.id, { block_id: 1, shm_id: 99, index: 0, length: 4 }) instanceof Error)
  assert.ok(
    engine.stream_push_shm(made.id, { block_id: 1, shm_id: pool.shm_id, index: 12, length: 8 }) instanceof Error,
  )
  assert.equal(engine.stream_attach_memfd(made.id, 7, 16), null)
  assert.ok(engine.stream_attach_memfd(made.id, -1, 16) instanceof Error)
})

test('create_engine returns injected or fake and connect_native defers', async () => {
  const fake = create_fake_engine()
  assert.equal(await create_engine({ engine: fake }), fake)
  const made = await create_engine({})
  assert.equal(made.kind, 'fake')
  const missing = await connect_native({
    get_env: () => null,
    library: '/nonexistent/libdominux-audio.so.1',
    load: async () => {
      throw new Error('missing')
    },
  })
  assert.ok(missing instanceof Error)
  const failing = await connect_native({ connect_native: () => new Error('absent') })
  assert.ok(failing instanceof Error)
  const fallback = await create_engine({ prefer_native: true, connect_native: () => new Error('absent') })
  assert.equal(fallback.kind, 'fake')
  const strict = await create_engine({
    prefer_native: true,
    connect_native: () => new Error('absent'),
    fallback_fake: false,
  })
  assert.ok(strict instanceof Error)
  const native = await create_engine({ prefer_native: true, connect_native: () => ({ kind: 'native' }) })
  assert.deepEqual(native, { kind: 'native' })
})
