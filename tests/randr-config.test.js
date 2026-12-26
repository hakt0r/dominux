// randr-config — SetCrtcConfig multi-output layout sequence, change events
// and protocol error handling over a fake configure hook.

import { test, assert } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { RANDR, RANDR_ERROR, RANDR_NOTIFY_MASK, RANDR_ROTATION } from 'rt:x11/server/protocol/randr.js'
import { open_client, request, send, u16, u32, i16 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const mode = (width, height, vrefresh = 60, name = `${width}x${height}`) => ({
  name, clock: Math.round((width * height * vrefresh) / 1000), hdisplay: width, vdisplay: height,
  hsyncStart: width + 8, hsyncEnd: width + 16, htotal: width + 160, hskew: 0,
  vsyncStart: height + 1, vsyncEnd: height + 4, vtotal: height + 40, vrefresh, flags: 0, type: 0,
})

const LEFT_MODES = [mode(1920, 1080, 60), mode(1280, 720, 60)]
const MIDDLE_MODES = [mode(1680, 1080, 60), mode(1920, 1080, 60)]
const RIGHT_MODES = [mode(1920, 1080, 60), mode(1280, 720, 60)]
const INACTIVE_MODES = [mode(2560, 1440, 60)]

const sequence_outputs = () => [
  {
    name: 'DP-1', id: 0x101, crtc: 0x11, drmCrtcId: 10, possibleCrtcs: [0x11],
    x: 0, y: 0, width: 0, height: 0, mmWidth: 508, mmHeight: 285,
    connected: true, active: false, primary: false, mode: null, modes: LEFT_MODES,
  },
  {
    name: 'HDMI-A-1', id: 0x102, crtc: 0x12, drmCrtcId: 11, possibleCrtcs: [0x12],
    x: 0, y: 0, width: 0, height: 0, mmWidth: 445, mmHeight: 285,
    connected: true, active: false, primary: false, mode: null, modes: MIDDLE_MODES,
  },
  {
    name: 'DP-2', id: 0x103, crtc: 0x13, drmCrtcId: 12, possibleCrtcs: [0x13],
    x: 0, y: 0, width: 0, height: 0, mmWidth: 508, mmHeight: 285,
    connected: true, active: false, primary: false, mode: null, modes: RIGHT_MODES,
  },
]

const layout_outputs = () => [
  {
    name: 'DP-1', id: 0x101, crtc: 0x11, drmCrtcId: 10, possibleCrtcs: [0x11, 0x12],
    x: 0, y: 0, width: 1920, height: 1080, mmWidth: 508, mmHeight: 285,
    connected: true, active: true, primary: true, mode: LEFT_MODES[0], modes: LEFT_MODES,
  },
  {
    name: 'HDMI-A-1', id: 0x102, crtc: 0x12, drmCrtcId: 11, possibleCrtcs: [0x12],
    x: 1920, y: 0, width: 1680, height: 1080, mmWidth: 445, mmHeight: 285,
    connected: true, active: true, primary: false, mode: MIDDLE_MODES[0], modes: MIDDLE_MODES,
  },
  {
    name: 'DP-3', id: 0x104, crtc: 0x14, drmCrtcId: 13, possibleCrtcs: [0x14],
    x: 0, y: 0, width: 0, height: 0, mmWidth: 600, mmHeight: 340,
    connected: true, active: false, primary: false, mode: null, modes: INACTIVE_MODES,
  },
]

const major = (state) => state.byName.get('RANDR').major

const parse_resources = (state, client) => {
  const bytes = send(state, client, request(major(state), RANDR.GetScreenResources, u32(ROOT_WINDOW))).bytes
  const view = view_of(bytes)
  const crtcs = view.getUint16(16, true)
  const outputs = view.getUint16(18, true)
  const modes = view.getUint16(20, true)
  const base = 32 + (crtcs + outputs) * 4
  return {
    bytes,
    timestamp: view.getUint32(8, true),
    configTimestamp: view.getUint32(12, true),
    modes: Array.from({ length: modes }, (_, index) => ({
      id: view.getUint32(base + index * 32, true),
      width: view.getUint16(base + index * 32 + 4, true),
      height: view.getUint16(base + index * 32 + 6, true),
      clock: view.getUint32(base + index * 32 + 8, true),
    })),
  }
}

const mode_id = (resources, width, height, refresh = 60) => {
  const clock = Math.round((width * height * refresh) / 1000) * 1000
  const found = resources.modes.find((entry) =>
    entry.width === width && entry.height === height && entry.clock === clock)
  return found?.id ?? 0
}

const set_crtc = (state, client, { crtc, mode: modeId = 0, outputs = [], x = 0, y = 0, rotation = 1 }) => {
  const body = [
    ...u32(crtc), ...u32(state.time), ...u32(state.time), ...i16(x), ...i16(y),
    ...u32(modeId), ...u16(rotation), ...u16(0), ...outputs.flatMap((id) => u32(id)),
  ]
  return send(state, client, request(major(state), RANDR.SetCrtcConfig, body)).bytes
}

const packets_of = (bytes) => {
  const out = []
  for (let at = 0; at + 32 <= bytes.length; at += 32) out.push(bytes.subarray(at, at + 32))
  return out
}

const parse_changes = (bytes, state) => {
  const packets = packets_of(bytes)
  const notify = state.byName.get('RANDR').firstEvent + 1
  const screen = state.byName.get('RANDR').firstEvent
  const view = (packet) => view_of(packet)
  return {
    packets,
    reply: packets.find((packet) => packet[0] === 1) ?? null,
    crtc: packets.filter((packet) => packet[0] === notify && packet[1] === 0).map((packet) => ({
      timestamp: view(packet).getUint32(4, true),
      crtc: view(packet).getUint32(12, true),
      mode: view(packet).getUint32(16, true),
      rotation: view(packet).getUint16(20, true),
      x: view(packet).getInt16(24, true),
      y: view(packet).getInt16(26, true),
      width: view(packet).getUint16(28, true),
      height: view(packet).getUint16(30, true),
    })),
    output: packets.filter((packet) => packet[0] === notify && packet[1] === 1).map((packet) => ({
      timestamp: view(packet).getUint32(4, true),
      configTimestamp: view(packet).getUint32(8, true),
      output: view(packet).getUint32(16, true),
      crtc: view(packet).getUint32(20, true),
      mode: view(packet).getUint32(24, true),
      rotation: view(packet).getUint16(28, true),
      connection: packet[30],
    })),
    screen: packets.filter((packet) => packet[0] === screen).map((packet) => ({
      timestamp: view(packet).getUint32(4, true),
      configTimestamp: view(packet).getUint32(8, true),
      root: view(packet).getUint32(12, true),
      requestor: view(packet).getUint32(16, true),
      width: view(packet).getUint16(24, true),
      height: view(packet).getUint16(26, true),
      mmWidth: view(packet).getUint16(28, true),
      mmHeight: view(packet).getUint16(30, true),
    })),
  }
}

const relayout_screen = (state, records) => {
  const active = records.filter((record) => record.active === true)
  if (active.length === 0) return
  state.screen.width = Math.max(...active.map((record) => (record.x ?? 0) + (record.width ?? 0)))
  state.screen.height = Math.max(...active.map((record) => (record.y ?? 0) + (record.height ?? 0)))
}

const fake_configure = (calls) => (target, change) => {
  calls.push({ ...change, outputIds: [...change.outputIds] })
  const records = target.hooks.ext.randr.outputs()
  const record = records.find((candidate) => candidate.id === change.outputId)
  if (record === undefined) return { ok: false, status: 3 }
  if (change.off === true) {
    record.active = false
    record.mode = null
    record.width = 0
    record.height = 0
  } else {
    record.active = true
    record.crtc = change.crtc
    record.x = change.x
    record.y = change.y
    record.mode = change.mode
    record.width = change.mode.width
    record.height = change.mode.height
  }
  relayout_screen(target, records)
  return { ok: true, status: 0 }
}

const sequence_state = () => {
  const { state, client } = open_client()
  const records = sequence_outputs()
  const calls = []
  state.hooks.ext.randr = { outputs: () => records, configure: fake_configure(calls) }
  const mask = RANDR_NOTIFY_MASK.ScreenChange | RANDR_NOTIFY_MASK.CrtcChange | RANDR_NOTIFY_MASK.OutputChange
  send(state, client, request(major(state), RANDR.SelectInput, [...u32(ROOT_WINDOW), ...u16(mask), ...u16(0)]))
  return { state, client, records, calls }
}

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
  const enabledLeft = parse_changes(set_crtc(state, client, {
    crtc: 0x11, mode: left1920, outputs: [0x101], x: 0, y: 0,
  }), state)
  assert.equal(enabledLeft.reply[1], 0, 'Success')
  assert.equal(view_of(enabledLeft.reply).getUint32(8, true), 6000)
  assert.equal(calls.length, 1)
  assert.deepEqual({
    crtc: calls[0].crtc, crtcId: calls[0].crtcId, outputId: calls[0].outputId,
    outputIds: calls[0].outputIds, modeId: calls[0].modeId, x: calls[0].x, y: calls[0].y,
    rotation: calls[0].rotation, reflect: calls[0].reflect, off: calls[0].off, primary: calls[0].primary,
  }, {
    crtc: 0x11, crtcId: 10, outputId: 0x101, outputIds: [0x101],
    modeId: left1920, x: 0, y: 0,
    rotation: RANDR_ROTATION.Rotate0, reflect: 0, off: false, primary: false,
  })
  assert.equal(calls[0].mode.id, left1920)
  assert.equal(calls[0].mode.name, '1920x1080')
  assert.deepEqual(enabledLeft.crtc, [{
    timestamp: 6000, crtc: 0x11, mode: left1920, rotation: 1, x: 0, y: 0, width: 1920, height: 1080,
  }])
  assert.equal(enabledLeft.output.length, 1)
  assert.equal(enabledLeft.output[0].output, 0x101)
  assert.equal(enabledLeft.output[0].crtc, 0x11)
  assert.equal(enabledLeft.output[0].mode, left1920)
  assert.equal(enabledLeft.output[0].connection, 0)
  assert.equal(enabledLeft.output[0].configTimestamp, 6000)
  assert.deepEqual(enabledLeft.screen, [{
    timestamp: 6000, configTimestamp: 6000, root: ROOT_WINDOW,
    requestor: ROOT_WINDOW, width: 1920, height: 1080, mmWidth: 508, mmHeight: 285,
  }])
  const configAfterLeft = parse_resources(state, client)
  assert.equal(configAfterLeft.timestamp, 6000)
  assert.equal(configAfterLeft.configTimestamp, 6000, 'config timestamp moves on a successful change')

  state.time = 7000
  const enabledMiddle = parse_changes(set_crtc(state, client, {
    crtc: 0x12, mode: middle1680, outputs: [0x102], x: 1920, y: 0,
  }), state)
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
  const enabledRight = parse_changes(set_crtc(state, client, {
    crtc: 0x13, mode: left1920, outputs: [0x103], x: 3600, y: 0,
  }), state)
  assert.equal(enabledRight.reply[1], 0)
  assert.equal(calls[2].crtcId, 12)
  assert.equal(calls[2].outputId, 0x103)
  assert.equal(enabledRight.crtc[0].crtc, 0x13)
  assert.equal(enabledRight.crtc[0].mode, left1920)
  assert.equal(enabledRight.screen[0].width, 5520)
  assert.equal(enabledRight.screen[0].height, 1080)

  state.time = 9000
  const changedMode = parse_changes(set_crtc(state, client, {
    crtc: 0x13, mode: right1280, outputs: [0x103], x: 3600, y: 0,
  }), state)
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
  const moved = parse_changes(set_crtc(state, client, {
    crtc: 0x13, mode: right1280, outputs: [0x103], x: 4240, y: 0,
  }), state)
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
    timestamp: 11000, crtc: 0x12, mode: 0, rotation: 1, x: 0, y: 0, width: 0, height: 0,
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
  const reenabled = parse_changes(set_crtc(state, client, {
    crtc: 0x12, mode: middle1680, outputs: [0x102], x: 1920, y: 0,
  }), state)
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

const error_state = () => {
  const { state, client } = open_client()
  const records = layout_outputs()
  const calls = []
  state.hooks.ext.randr = { outputs: () => records, configure: (target, change) => {
    calls.push(change)
    return { ok: true, status: 0 }
  } }
  return { state, client, records, calls }
}

const expect_error = (state, client, params, code, value) => {
  const bytes = set_crtc(state, client, params)
  assert.equal(bytes[0], 0, 'an error packet')
  assert.equal(bytes[1], code)
  if (value !== undefined) assert.equal(view_of(bytes).getUint32(4, true), value)
}

await test('SetCrtcConfig rejects unknown crtc, output, mode, clones and bad rotation', () => {
  const { state, client, calls } = error_state()
  const resources = parse_resources(state, client)
  const left1920 = mode_id(resources, 1920, 1080)
  const left1280 = mode_id(resources, 1280, 720)
  expect_error(state, client, { crtc: 0xdead, mode: left1920, outputs: [0x101] },
    RANDR_ERROR.BadRRCrtc, 0xdead)
  expect_error(state, client, { crtc: 0x11, mode: left1920, outputs: [0x999] },
    RANDR_ERROR.BadRROutput, 0x999)
  expect_error(state, client, { crtc: 0x11, mode: 0xdead, outputs: [0x101] },
    RANDR_ERROR.BadRRMode, 0xdead)
  expect_error(state, client, { crtc: 0x11, mode: left1920, outputs: [0x101, 0x102] }, ERROR.Match)
  expect_error(state, client, { crtc: 0x12, mode: left1920, outputs: [0x101] }, ERROR.Match)
  expect_error(state, client, {
    crtc: 0x11, mode: left1280, outputs: [0x101], rotation: RANDR_ROTATION.Rotate90,
  }, ERROR.Match)
  assert.equal(state.randrWarnedRotation, true, 'unsupported rotation is logged once')
  expect_error(state, client, {
    crtc: 0x11, mode: left1280, outputs: [0x101],
    rotation: RANDR_ROTATION.Rotate0 | RANDR_ROTATION.ReflectY,
  }, ERROR.Match)
  assert.equal(calls.length, 0, 'no invalid configuration reaches the backend')
})

await test('SetCrtcConfig maps boolean, Error and status hook outcomes', () => {
  const run = (configure) => {
    const { state, client } = open_client()
    const records = layout_outputs()
    const calls = []
    state.hooks.ext.randr = { outputs: () => records, configure: (target, change) => {
      calls.push(change)
      return configure
    } }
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
