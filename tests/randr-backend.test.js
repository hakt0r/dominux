// randr-backend — the modeset hook contract over fake KMS ops: enable three
// heads, move, change mode, rollback, disable only one, re-enable and rescan.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { randr_configure } from '../src/backend/modeset.js'
import { active_heads } from '../src/backend/head-model.js'
import { carry_damage } from '../src/server/damage-frame.js'
import { changeFor, expectFailed, expectOk, mode, setup, targetOf } from './randr-backend-helpers.js'

await test('configure enables three heads with a 5520x1080 virtual root', async () => {
  const { state, backend, ops, calls } = setup()
  expectOk(await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops))
  expectOk(await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops))
  expectOk(await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops))
  assert.equal(active_heads(backend).length, 3, 'all three outputs are active')
  assert.equal(calls.set.length, 0, 'CRTC commits wait for the first composed frame')
  assert.equal(active_heads(backend).every((head) => head.modeSet === false), true)
  assert.equal(calls.modes.length, 3)
  assert.equal(calls.allocs.length, 3)
  assert.equal(backend.multihead, true)
  assert.equal(backend.rootImage.width, 5520, 'the virtual root spans all three heads')
  assert.equal(backend.rootImage.height, 1080)
  assert.equal(state.screen.width, 5520)
  assert.equal(state.screen.height, 1080)
  assert.equal(state.resources.get(ROOT_WINDOW).width, 5520)
  assert.equal(state.resources.get(ROOT_WINDOW).height, 1080)
  assert.equal(state.input.evdev[0].width, 5520, 'input bounds follow the root')
  assert.equal(backend.kms.crtcId, 40, 'the legacy kms alias names the primary head')
  assert.equal(backend.kms.mode.name, '1920x1080')
  assert.equal(backend.drmFd, 5)
  const [left, middle, right] = state.backend.outputs
  assert.equal(left.active, true)
  assert.equal(left.primary, true)
  assert.equal(left.x, 0)
  assert.equal(middle.active, true)
  assert.equal(middle.x, 1920)
  assert.equal(right.active, true)
  assert.equal(right.x, 3840)
  assert.equal(right.width, 1680)
  assert.equal(right.mode.name, '1680x1050')
  const full = backend.residualDamage.at(-1)
  assert.deepEqual(full, { x: 0, y: 0, width: 5520, height: 1080 }, 'a layout sets full-root damage')
  carry_damage(state, [])
})

await test('moving a head changes layout without reallocating buffers or touching the CRTC', async () => {
  const { state, backend, ops, calls } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops)
  const sets = calls.set.length
  const allocs = calls.allocs.length
  const middle = active_heads(backend).find((head) => head.connectorId === 11)
  const before = middle.exportImages
  expectOk(await randr_configure(state, changeFor(state, 11, { x: 2000, y: 0 }), ops))
  assert.equal(calls.set.length, sets, 'no CRTC was reprogrammed for a move')
  assert.equal(calls.allocs.length, allocs, 'no scanout buffers were replaced for a move')
  assert.equal(middle.exportImages, before, 'the head kept its scanout buffers')
  assert.equal(middle.x, 2000)
  assert.equal(targetOf(state, 11).x, 2000)
  assert.equal(state.screen.width, 5520)
  assert.equal(state.input.evdev[0].width, 5520)
  carry_damage(state, [])
})

await test('mode change swaps buffers, updates the root and rolls back on CRTC failure', async () => {
  const { state, backend, ops, calls, hooks } = setup()
  await randr_configure(state, changeFor(state, 10, { x: 0, y: 0, primary: true }), ops)
  await randr_configure(state, changeFor(state, 11, { x: 1920, y: 0 }), ops)
  await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0 }), ops)
  const right = active_heads(backend).find((head) => head.connectorId === 12)
  const oldImages = right.exportImages
  const oldFbs = [...right.exportFbs]
  const sets = calls.set.length
  const disposes = calls.disposes.length
  expectOk(await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0, modeName: '1280x720' }), ops))
  assert.equal(calls.set.length, sets + 1, 'the new mode was committed once')
  assert.notEqual(right.exportImages, oldImages, 'new scanout targets replaced the old ones')
  assert.equal(right.mode.name, '1280x720')
  assert.equal(right.width, 1280)
  assert.equal(right.height, 720)
  assert.equal(targetOf(state, 12).width, 1280)
  assert.equal(targetOf(state, 12).mode.name, '1280x720')
  assert.equal(state.screen.width, 5120, 'the root shrank with the right head mode')
  assert.equal(state.screen.height, 1080)
  assert.equal(backend.rootImage.width, 5120)
  assert.ok(calls.disposes.length > disposes, 'the old targets were released after the commit')
  const committed = calls.set.at(-1)
  assert.equal(committed.mode.name, '1280x720')
  assert.equal(committed.fbId, right.exportFbs[0])
  assert.notEqual(committed.fbId, oldFbs[0])
  const keptImages = right.exportImages
  const keptFbs = [...right.exportFbs]
  const allocs = calls.allocs.length
  const setCount = calls.set.length
  hooks.fail_set = () => true
  const failed = await randr_configure(state, changeFor(state, 12, { x: 3840, y: 0, modeName: '1680x1050' }), ops)
  expectFailed(failed)
  hooks.fail_set = null
  assert.equal(calls.allocs.length, allocs + 1, 'the new buffers were allocated before the failed commit')
  assert.equal(calls.set.length, setCount + 1)
  const failedFbs = calls.allocs.at(-1).fbs
  assert.ok(calls.disposes.at(-1).fbs.includes(failedFbs[0]), 'the failed allocation was released')
  assert.equal(right.exportImages, keptImages, 'the old head keeps its buffers after rollback')
  assert.deepEqual(right.exportFbs, keptFbs)
  assert.equal(right.mode.name, '1280x720', 'the old mode stayed active')
  assert.equal(right.width, 1280)
  assert.equal(state.screen.width, 5120)
  carry_damage(state, [])
})
