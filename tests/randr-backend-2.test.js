// randr-backend — the modeset hook contract over fake KMS ops: enable three
// heads, move, change mode, rollback, disable only one, re-enable and rescan.

import { assert, test } from 'test:runner'
import { randr_configure, randr_rescan } from '../src/backend/modeset.js'
import { active_heads } from '../src/backend/head-model.js'
import { RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'
import { carry_damage } from '../src/server/damage-frame.js'
import { changeFor, connector, expectFailed, expectOk, mode, setup, targetOf } from './randr-backend-helpers.js'

await test('disabling the middle head touches only that CRTC and keeps the others intact', async () => {
  const { state, backend, ops, calls, hooks } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops)
  const [left, middle, right] = active_heads(backend)
  const leftImages = left.exportImages
  const rightImages = right.exportImages
  const disables = calls.disable.length
  hooks.fail_disable = true
  expectFailed(await randr_configure(state, changeFor(state, 11, { off: true, outputIds: [] }), ops))
  hooks.fail_disable = false
  assert.equal(active_heads(backend).length, 3, 'a failed disable leaves the head active')
  assert.equal(calls.disable.length, disables + 1)
  const target = targetOf(state, 11)
  const off = {
    crtc: target.crtc,
    crtcId: target.drmCrtcId,
    outputId: target.id,
    outputIds: [],
    mode: null,
    modeId: 0,
    x: 0,
    y: 0,
    rotation: RANDR_ROTATION.Rotate0,
    reflect: 0,
    off: true,
    primary: false,
  }
  expectOk(await randr_configure(state, off, ops))
  assert.equal(calls.disable.length, disables + 2, 'only the middle CRTC was disabled')
  assert.equal(calls.disable.at(-1).crtcId, middle.drmCrtcId)
  assert.equal(active_heads(backend).length, 2, 'two heads remain active')
  assert.equal(middle.active, false)
  assert.equal(left.active, true)
  assert.equal(right.active, true)
  assert.equal(left.exportImages, leftImages, 'the left head was untouched')
  assert.equal(right.exportImages, rightImages, 'the right head was untouched')
  assert.equal(targetOf(state, 11).active, false)
  assert.equal(targetOf(state, 11).mode, null)
  assert.equal(targetOf(state, 11).width, 0)
  assert.equal(targetOf(state, 11).height, 0)
  assert.equal(state.screen.width, 5520, 'the right head still defines the 5520 root')
  assert.equal(state.screen.height, 1080)
  assert.equal(backend.rootImage.width, 5520)
  assert.equal(active_heads(backend).find((head) => head.connectorId === 10).primary, true)
  carry_damage(state, [])
  expectOk(await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops))
  assert.equal(active_heads(backend).length, 3, 're-enabling the middle head restores three')
  assert.equal(targetOf(state, 11).active, true)
  assert.equal(targetOf(state, 11).x, 1920)
  assert.equal(targetOf(state, 11).width, 1920)
  assert.equal(state.screen.width, 5520)
  carry_damage(state, [])
})

await test('configure rejects clones, non-zero rotation/reflection and a moved crtc', async () => {
  const { state, backend, ops, calls } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  const left = targetOf(state, 10)
  const right = targetOf(state, 12)
  const before = { set: calls.set.length, allocs: calls.allocs.length, modes: calls.modes.length }
  expectFailed(
    await randr_configure(state, {
      ...changeFor(state, 10, { x: 0, y: 0 }),
      outputIds: [left.id, right.id],
    }, ops),
  )
  expectFailed(
    await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, rotation: RANDR_ROTATION.Rotate90 }), ops),
  )
  expectFailed(
    await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, reflect: RANDR_ROTATION.ReflectX }), ops),
  )
  expectFailed(await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, crtcId: 41 }), ops))
  assert.deepEqual(
    { set: calls.set.length, allocs: calls.allocs.length, modes: calls.modes.length },
    before,
    'invalid changes reached no KMS operation',
  )
  assert.equal(active_heads(backend)[0].drmCrtcId, 40)
  carry_damage(state, [])
})

await test('rescan keeps active heads and auto-enables usable connectors right of them', async () => {
  const { state, backend, card, ops, hooks } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 1920, y: 0 }), ops)
  const keptBefore = active_heads(backend)
    .map((head) => [head.connectorId, head.x, head.width, head.mode.name])
    .filter(([id]) => id === 10 || id === 12)
  const hotplug = connector(13, 'DP-2', [mode('2560x1440', 2560, 1440)], 0)
  hooks.drm = { ...card.drm, connectors: [...card.drm.connectors, hotplug] }
  state.randrRescanAt = undefined
  const changed = await randr_rescan(state, ops)
  assert.equal(changed, true)
  const outputs = state.backend.outputs
  const kept = active_heads(backend)
    .map((head) => [head.connectorId, head.x, head.width, head.mode.name])
    .filter(([id]) => id === 10 || id === 12)
  assert.deepEqual(kept, keptBefore, 'existing heads kept their mode and position')
  for (const record of outputs) {
    if (
      record.connectorId === 10 || record.connectorId === 11 || record.connectorId === 12 || record.connectorId === 13
    ) {
      assert.equal(record.active, true, `${record.name} enabled`)
    }
  }
  const added = outputs.find((record) => record.connectorId === 13)
  assert.ok(added !== undefined, 'the hotplugged connector appears in the table')
  assert.equal(added.name, 'DP-2')
  assert.equal(added.connected, true)
  assert.equal(added.mode.name, '2560x1440', 'auto-enable picked the preferred mode')
  assert.equal(added.x, 5520, 'placed right of the existing layout')
  assert.equal(state.screen.width, 8080, 'the root grew to include the new head')
  carry_damage(state, [])
  state.randrRescanAt = 0
  assert.equal(await randr_rescan(state, ops), false, 'an unchanged rescan reports no change')
})
