// randr-config — SetCrtcConfig multi-output layout sequence, change events
// and protocol error handling over a fake configure hook.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { RANDR, RANDR_ERROR, RANDR_NOTIFY_MASK, RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'
import { open_client, request, send, u16, u32 } from './wire.js'
import {
  error_state,
  expect_error,
  layout_outputs,
  major,
  mode,
  mode_id,
  parse_changes,
  parse_resources,
  sequence_state,
  set_crtc,
} from './randr-config-helpers.js'

await test('SetCrtcConfig accepts mode None with the output listed', () => {
  const { state, client, calls } = sequence_state()
  const resources = parse_resources(state, client)
  const left1920 = mode_id(resources, 1920, 1080)
  set_crtc(state, client, { crtc: 0x11, mode: left1920, outputs: [0x101] })
  calls.length = 0
  const bytes = set_crtc(state, client, { crtc: 0x11, mode: 0, outputs: [0x101] })
  const result = parse_changes(bytes, state)
  assert.equal(result.reply[1], 0)
  assert.equal(calls[0].off, true)
  assert.equal(calls[0].outputId, 0x101)
  assert.deepEqual(calls[0].outputIds, [0x101])
  assert.equal(result.output[0].crtc, 0)
  assert.equal(result.output[0].mode, 0)
})

await test('SetCrtcConfig rejects unknown crtc, output, mode, clones and bad rotation', () => {
  const { state, client, calls } = error_state()
  const resources = parse_resources(state, client)
  const left1920 = mode_id(resources, 1920, 1080)
  const left1280 = mode_id(resources, 1280, 720)
  expect_error(state, client, { crtc: 0xdead, mode: left1920, outputs: [0x101] }, RANDR_ERROR.BadRRCrtc, 0xdead)
  expect_error(state, client, { crtc: 0x11, mode: left1920, outputs: [0x999] }, RANDR_ERROR.BadRROutput, 0x999)
  expect_error(state, client, { crtc: 0x11, mode: 0xdead, outputs: [0x101] }, RANDR_ERROR.BadRRMode, 0xdead)
  expect_error(state, client, { crtc: 0x11, mode: left1920, outputs: [0x101, 0x102] }, ERROR.Match)
  expect_error(state, client, { crtc: 0x12, mode: left1920, outputs: [0x101] }, ERROR.Match)
  expect_error(state, client, {
    crtc: 0x11,
    mode: left1280,
    outputs: [0x101],
    rotation: RANDR_ROTATION.Rotate90,
  }, ERROR.Match)
  assert.equal(state.randrWarnedRotation, true, 'unsupported rotation is logged once')
  expect_error(state, client, {
    crtc: 0x11,
    mode: left1280,
    outputs: [0x101],
    rotation: RANDR_ROTATION.Rotate0 | RANDR_ROTATION.ReflectY,
  }, ERROR.Match)
  assert.equal(calls.length, 0, 'no invalid configuration reaches the backend')
})

await test('SetCrtcConfig maps boolean, Error and status hook outcomes', () => {
  const run = (configure) => {
    const { state, client } = open_client()
    const records = layout_outputs()
    const calls = []
    state.hooks.ext.randr = {
      outputs: () => records,
      configure: (target, change) => {
        calls.push(change)
        return configure
      },
    }
    const mask = RANDR_NOTIFY_MASK.ScreenChange | RANDR_NOTIFY_MASK.CrtcChange | RANDR_NOTIFY_MASK.OutputChange
    send(state, client, request(major(state), RANDR.SelectInput, [...u32(ROOT_WINDOW), ...u16(mask), ...u16(0)]))
    const resources = parse_resources(state, client)
    const left1280 = mode_id(resources, 1280, 720)
    const bytes = set_crtc(state, client, { crtc: 0x11, mode: left1280, outputs: [0x101] })
    return { result: parse_changes(bytes, state), calls }
  }
  const accepted = run(true)
  assert.equal(accepted.result.reply[1], 0, 'boolean true is Success')
  assert.equal(accepted.result.crtc.length, 1, 'CrtcChange is emitted for the target')
  assert.equal(accepted.result.output.length, 1, 'OutputChange is emitted for the target')
  assert.equal(accepted.result.screen.length, 0, 'unchanged geometry emits no ScreenChange')
  const rejected = run(false)
  assert.equal(rejected.result.reply[1], 3, 'boolean false is Failed')
  assert.deepEqual(rejected.result.crtc, [])
  assert.deepEqual(rejected.result.screen, [])
  const errored = run(new Error('no kms'))
  assert.equal(errored.result.reply[1], 3, 'an Error is Failed')
  assert.deepEqual(errored.result.output, [])
  const status = run({ status: 2 })
  assert.equal(status.result.reply[1], 2, 'a numeric status is preserved')
  assert.deepEqual(status.result.screen, [])
})
