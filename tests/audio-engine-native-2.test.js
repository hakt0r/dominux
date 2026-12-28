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
test('native shm pools read mapped memfd bytes into stream pushes and release cleanly', async () => {
  const shim = shim_backed()
  const backend = fake_backend()
  const engine = await create_native_engine({ backend, shim })
  assert.equal(engine.memfd, true)
  assert.equal(await engine.start({}), null)
  const pool = await engine.create_shm(64)
  assert.deepEqual({ fd: pool.fd, size: pool.size }, { fd: 5, size: 64 })
  shim.buffer.set(Uint8Array.from([9, 8, 7, 6]), 4)
  const made = await engine.stream_create({ direction: 'playback', format: SAMPLE_S16LE, channels: 1, rate: 48000 })
  const pushed = await engine.stream_push_shm(made.id, { block_id: 1, shm_id: pool.shm_id, index: 4, length: 4 })
  assert.equal(pushed.accepted, 4)
  const push_call = backend.state.calls.filter((entry) => entry[0] === 'stream_push').at(-1)
  assert.deepEqual(push_call[2], [9, 8, 7, 6])
  assert.ok((await engine.stream_push_shm(made.id, { block_id: 1, shm_id: 9, index: 0, length: 4 })) instanceof Error)
  assert.equal(await engine.release_shm(pool.shm_id), null)
  assert.ok((await engine.release_shm(pool.shm_id)) instanceof Error)
  await engine.stop()
  assert.deepEqual(shim.closed, [5])

  const without = await create_native_engine({ backend: fake_backend() })
  assert.equal(without.memfd, false)
  assert.equal(without.create_shm, undefined)
})
