// randr-config — SetCrtcConfig multi-output layout sequence, change events
// and protocol error handling over a fake configure hook.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'
import {
  mode,
  mode_id,
  parse_changes,
  parse_resources,
  sequence_state,
  set_crtc,
  view_of,
} from './randr-config-helpers.js'

await test('SetCrtcConfig mirrors the xrandr multi-output sequence', () => {
  const { state, client, records, calls } = sequence_state()
  state.time = 5000
  const initial = parse_resources(state, client)
  const left1920 = mode_id(initial, 1920, 1080)
  const left1280 = mode_id(initial, 1280, 720)
  const middle1680 = mode_id(initial, 1680, 1080)
  const middle1920 = mode_id(initial, 1920, 1080)
  const right1280 = mode_id(initial, 1280, 720)
  assert.ok(left1920 > 0 && left1280 > 0 && middle1680 > 0 && middle1920 > 0 && right1280 > 0)

  state.time = 6000
  const enabledLeft = parse_changes(
    set_crtc(state, client, {
      crtc: 0x11,
      mode: left1920,
      outputs: [0x101],
      x: 0,
      y: 0,
    }),
    state,
  )
  assert.equal(enabledLeft.reply[1], 0, 'Success')
  assert.equal(view_of(enabledLeft.reply).getUint32(8, true), 6000)
  assert.equal(calls.length, 1)
  assert.deepEqual({
    crtc: calls[0].crtc,
    crtcId: calls[0].crtcId,
    outputId: calls[0].outputId,
    outputIds: calls[0].outputIds,
    modeId: calls[0].modeId,
    x: calls[0].x,
    y: calls[0].y,
    rotation: calls[0].rotation,
    reflect: calls[0].reflect,
    off: calls[0].off,
    primary: calls[0].primary,
  }, {
    crtc: 0x11,
    crtcId: 10,
    outputId: 0x101,
    outputIds: [0x101],
    modeId: left1920,
    x: 0,
    y: 0,
    rotation: RANDR_ROTATION.Rotate0,
    reflect: 0,
    off: false,
    primary: false,
  })
  assert.equal(calls[0].mode.id, left1920)
  assert.equal(calls[0].mode.name, '1920x1080')
  assert.deepEqual(enabledLeft.crtc, [{
    timestamp: 6000,
    crtc: 0x11,
    mode: left1920,
    rotation: 1,
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
  }])
  assert.equal(enabledLeft.output.length, 1)
  assert.equal(enabledLeft.output[0].output, 0x101)
  assert.equal(enabledLeft.output[0].crtc, 0x11)
  assert.equal(enabledLeft.output[0].mode, left1920)
  assert.equal(enabledLeft.output[0].connection, 0)
  assert.equal(enabledLeft.output[0].configTimestamp, 6000)
  assert.deepEqual(enabledLeft.screen, [{
    timestamp: 6000,
    configTimestamp: 6000,
    root: ROOT_WINDOW,
    requestor: ROOT_WINDOW,
    width: 1920,
    height: 1080,
    mmWidth: 508,
    mmHeight: 285,
  }])
  const configAfterLeft = parse_resources(state, client)
  assert.equal(configAfterLeft.timestamp, 6000)
  assert.equal(configAfterLeft.configTimestamp, 6000, 'config timestamp moves on a successful change')

  state.time = 7000
  const enabledMiddle = parse_changes(
    set_crtc(state, client, {
      crtc: 0x12,
      mode: middle1680,
      outputs: [0x102],
      x: 1920,
      y: 0,
    }),
    state,
  )
  assert.equal(enabledMiddle.reply[1], 0)
  assert.equal(calls[1].crtcId, 11)
  assert.equal(calls[1].outputId, 0x102)
  assert.deepEqual(calls[1].outputIds, [0x102])
  assert.equal(calls[1].modeId, middle1680)
  assert.equal(calls[1].x, 1920)
  assert.equal(enabledMiddle.crtc[0].crtc, 0x12)
  assert.equal(enabledMiddle.crtc[0].x, 1920)
  assert.equal(enabledMiddle.crtc[0].width, 1680)
  assert.equal(enabledMiddle.screen[0].width, 3600)
  assert.equal(enabledMiddle.screen[0].height, 1080)

  state.time = 8000
  const enabledRight = parse_changes(
    set_crtc(state, client, {
      crtc: 0x13,
      mode: left1920,
      outputs: [0x103],
      x: 3600,
      y: 0,
    }),
    state,
  )
  assert.equal(enabledRight.reply[1], 0)
  assert.equal(calls[2].crtcId, 12)
  assert.equal(calls[2].outputId, 0x103)
  assert.equal(enabledRight.crtc[0].crtc, 0x13)
  assert.equal(enabledRight.crtc[0].mode, left1920)
  assert.equal(enabledRight.screen[0].width, 5520)
  assert.equal(enabledRight.screen[0].height, 1080)

  state.time = 9000
  const changedMode = parse_changes(
    set_crtc(state, client, {
      crtc: 0x13,
      mode: right1280,
      outputs: [0x103],
      x: 3600,
      y: 0,
    }),
    state,
  )
  assert.equal(changedMode.reply[1], 0)
  assert.equal(calls[3].modeId, right1280)
  assert.equal(calls[3].mode.name, '1280x720')
  assert.equal(changedMode.crtc[0].crtc, 0x13)
  assert.equal(changedMode.crtc[0].mode, right1280)
  assert.equal(changedMode.crtc[0].width, 1280)
  assert.equal(changedMode.crtc[0].height, 720)
  assert.equal(changedMode.output[0].mode, right1280)
  assert.equal(changedMode.output[0].crtc, 0x13)
  assert.equal(changedMode.screen[0].width, 4880)
  assert.equal(changedMode.screen[0].height, 1080)
  assert.equal(changedMode.screen[0].configTimestamp, 9000)
  const configAfterMode = parse_resources(state, client)
  assert.equal(configAfterMode.configTimestamp, 9000)
  assert.equal(configAfterMode.timestamp, 9000)

  state.time = 10000
  const moved = parse_changes(
    set_crtc(state, client, {
      crtc: 0x13,
      mode: right1280,
      outputs: [0x103],
      x: 4240,
      y: 0,
    }),
    state,
  )
  assert.equal(moved.reply[1], 0)
  assert.equal(calls[4].x, 4240)
  assert.equal(calls[4].y, 0)
  assert.equal(moved.crtc[0].crtc, 0x13)
  assert.equal(moved.crtc[0].x, 4240)
  assert.equal(moved.crtc[0].width, 1280)
  assert.equal(moved.output[0].output, 0x103)
  assert.equal(moved.screen[0].width, 5520)
  assert.equal(moved.screen[0].height, 1080)

  state.time = 11000
  const disabled = parse_changes(set_crtc(state, client, { crtc: 0x12, mode: 0, outputs: [] }), state)
  assert.equal(disabled.reply[1], 0)
  assert.equal(calls[5].crtc, 0x12)
  assert.equal(calls[5].crtcId, 11)
  assert.equal(calls[5].outputId, 0x102)
  assert.deepEqual(calls[5].outputIds, [])
  assert.equal(calls[5].mode, null)
  assert.equal(calls[5].modeId, 0)
  assert.equal(calls[5].off, true)
  assert.deepEqual(disabled.crtc, [{
    timestamp: 11000,
    crtc: 0x12,
    mode: 0,
    rotation: 1,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  }])
  assert.equal(disabled.output.length, 1)
  assert.equal(disabled.output[0].output, 0x102)
  assert.equal(disabled.output[0].crtc, 0)
  assert.equal(disabled.output[0].mode, 0)
  assert.equal(disabled.output[0].connection, 0)
  assert.equal(disabled.screen.length, 1)
  assert.equal(disabled.screen[0].width, 5520)
  assert.equal(disabled.screen[0].height, 1080)
  const leftRecord = records.find((record) => record.id === 0x101)
  const rightRecord = records.find((record) => record.id === 0x103)
  const middleRecord = records.find((record) => record.id === 0x102)
  assert.equal(leftRecord.active, true, 'left output is untouched')
  assert.equal(leftRecord.x, 0)
  assert.equal(leftRecord.width, 1920)
  assert.equal(rightRecord.active, true, 'right output is untouched')
  assert.equal(rightRecord.x, 4240)
  assert.equal(rightRecord.width, 1280)
  assert.equal(middleRecord.active, false, 'only the middle output is disabled')

  state.time = 12000
  const reenabled = parse_changes(
    set_crtc(state, client, {
      crtc: 0x12,
      mode: middle1680,
      outputs: [0x102],
      x: 1920,
      y: 0,
    }),
    state,
  )
  assert.equal(reenabled.reply[1], 0)
  assert.equal(calls[6].off, false)
  assert.equal(calls[6].outputId, 0x102)
  assert.equal(calls[6].modeId, middle1680)
  assert.equal(middleRecord.active, true)
  assert.equal(middleRecord.width, 1680)
  assert.equal(reenabled.screen[0].width, 5520)
  assert.equal(reenabled.screen[0].height, 1080)
  assert.equal(records.filter((record) => record.active === true).length, 3)
})
