// audio latency — simple control mutations avoid full snapshot work and the
// native adapter reuses its cached device target instead of resnapshotting.

import { assert, test } from 'test:runner'
import { setup, UID } from './audio-service-helpers.js'
import { started } from './audio-engine-native-helpers.js'
const encoder = new TextEncoder()
const decoder = new TextDecoder()
const read_lines = (transport, conn) => {
  let text = ''
  for (;;) {
    const chunk = transport.client_receive(conn, 1 << 20)
    if (chunk === null) break
    if (chunk.bytes.length > 0) text += decoder.decode(chunk.bytes)
  }
  return text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))
}

test('set_mute and set_volume reuse cached snapshot fields instead of refreshing levels and devices', async () => {
  const { service } = await setup()
  const raw = await service.snapshot()
  assert.equal(raw.devices.length, 1)
  let levels_calls = 0
  let devices_calls = 0
  const original_levels = service.engine.levels
  const original_devices = service.engine.devices
  service.engine.levels = (...args) => {
    levels_calls += 1
    return original_levels(...args)
  }
  service.engine.devices = (...args) => {
    devices_calls += 1
    return original_devices(...args)
  }
  const muted = await service.control({
    op: 'set_mute',
    kind: 'sink',
    name: 'alsa_output.dummy.analog-stereo',
    mute: true,
  })
  assert.equal(muted.ok, true)
  assert.equal(muted.state.nodes[0].mute, true)
  assert.equal(muted.state.devices.length, 1)
  assert.deepEqual(muted.state.levels, raw.levels)
  assert.equal(levels_calls, 0)
  assert.equal(devices_calls, 0)
  const volume = await service.control({ op: 'set_volume', kind: 'sink', percent: 40 })
  assert.equal(volume.ok, true)
  assert.equal(levels_calls, 0)
  assert.equal(devices_calls, 0)
  await service.stop()
})

test('levels and devices control ops only query the engine field they return', async () => {
  const { service } = await setup()
  let levels_calls = 0
  let devices_calls = 0
  const original_levels = service.engine.levels
  const original_devices = service.engine.devices
  service.engine.levels = (...args) => {
    levels_calls += 1
    return original_levels(...args)
  }
  service.engine.devices = (...args) => {
    devices_calls += 1
    return original_devices(...args)
  }
  const levels = await service.control({ op: 'levels' })
  assert.equal(levels.ok, true)
  assert.equal(levels_calls, 1)
  assert.equal(devices_calls, 0)
  const devices = await service.control({ op: 'devices' })
  assert.equal(devices.ok, true)
  assert.equal(devices_calls, 1)
  assert.equal(levels_calls, 1)
  await service.stop()
})

test('a slow snapshot on one control connection does not block an action on another', async () => {
  const { service, transport, engine } = await setup({
    service: { control_path: '/run/dominux/audio/control', hotplug: false },
  })
  const original_levels = engine.levels
  let release = null
  engine.levels = () => new Promise((resolve) => {
    release = () => resolve(original_levels())
  })
  const snapshot_conn = transport.connect('control', { peer_uid: UID })
  const action_conn = transport.connect('control', { peer_uid: UID })
  transport.client_write(snapshot_conn, encoder.encode('{"op":"snapshot"}\n'))
  await service.tick()
  assert.equal(typeof release, 'function', 'the snapshot is blocked on levels')
  transport.client_write(
    action_conn,
    encoder.encode('{"op":"set_mute","kind":"sink","name":"alsa_output.dummy.analog-stereo","mute":true}\n'),
  )
  await service.tick()
  const actions = read_lines(transport, action_conn)
  assert.equal(actions.length, 1)
  assert.equal(actions[0].ok, true)
  assert.equal(actions[0].state.nodes[0].mute, true)
  assert.equal(read_lines(transport, snapshot_conn).length, 0, 'the slow snapshot is still pending')
  release()
  await service.tick()
  const snapshots = read_lines(transport, snapshot_conn)
  assert.equal(snapshots.length, 1)
  assert.equal(snapshots[0].ok, true)
  transport.client_close(snapshot_conn)
  transport.client_close(action_conn)
  await service.tick()
  await service.stop()
})

test('native adapter applies mute and volume to cached devices without another snapshot', async () => {
  const { engine, backend } = await started()
  const snapshots = () => backend.state.calls.filter((entry) => entry[0] === 'snapshot').length
  const before = snapshots()
  assert.equal(await engine.set_mute(1, true), null)
  assert.equal(snapshots(), before, 'set_mute reused the cached device id')
  assert.equal(backend.state.calls.filter((entry) => entry[0] === 'set_mute').length, 1)
  assert.equal(await engine.set_mute(1, false), null)
  assert.equal(snapshots(), before)
  assert.equal(await engine.set_volume(1, 0.5, 2), null)
  assert.equal(snapshots(), before, 'set_volume with channels reused the cached device id')
  assert.ok(backend.state.calls.some((entry) => entry[0] === 'set_volume'))
  const failed = await engine.set_mute(999, true)
  assert.ok(failed instanceof Error)
  assert.equal(snapshots(), before + 1, 'unknown targets still refresh once before failing')
})
