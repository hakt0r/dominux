// randr-config — SetCrtcConfig multi-output layout sequence, change events
// and protocol error handling over a fake configure hook.

import { assert } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { RANDR, RANDR_NOTIFY_MASK } from 'rt:x11/server/protocol/randr.js'
import { i16, open_client, request, send, u16, u32 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const mode = (width, height, vrefresh = 60, name = `${width}x${height}`) => ({
  name,
  clock: Math.round((width * height * vrefresh) / 1000),
  hdisplay: width,
  vdisplay: height,
  hsyncStart: width + 8,
  hsyncEnd: width + 16,
  htotal: width + 160,
  hskew: 0,
  vsyncStart: height + 1,
  vsyncEnd: height + 4,
  vtotal: height + 40,
  vrefresh,
  flags: 0,
  type: 0,
})

const LEFT_MODES = [mode(1920, 1080, 60), mode(1280, 720, 60)]
const MIDDLE_MODES = [mode(1680, 1080, 60), mode(1920, 1080, 60)]
const RIGHT_MODES = [mode(1920, 1080, 60), mode(1280, 720, 60)]
const INACTIVE_MODES = [mode(2560, 1440, 60)]

const sequence_outputs = () => [
  {
    name: 'DP-1',
    id: 0x101,
    crtc: 0x11,
    drmCrtcId: 10,
    possibleCrtcs: [0x11],
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    mmWidth: 508,
    mmHeight: 285,
    connected: true,
    active: false,
    primary: false,
    mode: null,
    modes: LEFT_MODES,
  },
  {
    name: 'HDMI-A-1',
    id: 0x102,
    crtc: 0x12,
    drmCrtcId: 11,
    possibleCrtcs: [0x12],
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    mmWidth: 445,
    mmHeight: 285,
    connected: true,
    active: false,
    primary: false,
    mode: null,
    modes: MIDDLE_MODES,
  },
  {
    name: 'DP-2',
    id: 0x103,
    crtc: 0x13,
    drmCrtcId: 12,
    possibleCrtcs: [0x13],
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    mmWidth: 508,
    mmHeight: 285,
    connected: true,
    active: false,
    primary: false,
    mode: null,
    modes: RIGHT_MODES,
  },
]

const layout_outputs = () => [
  {
    name: 'DP-1',
    id: 0x101,
    crtc: 0x11,
    drmCrtcId: 10,
    possibleCrtcs: [0x11, 0x12],
    x: 0,
    y: 0,
    width: 1920,
    height: 1080,
    mmWidth: 508,
    mmHeight: 285,
    connected: true,
    active: true,
    primary: true,
    mode: LEFT_MODES[0],
    modes: LEFT_MODES,
  },
  {
    name: 'HDMI-A-1',
    id: 0x102,
    crtc: 0x12,
    drmCrtcId: 11,
    possibleCrtcs: [0x12],
    x: 1920,
    y: 0,
    width: 1680,
    height: 1080,
    mmWidth: 445,
    mmHeight: 285,
    connected: true,
    active: true,
    primary: false,
    mode: MIDDLE_MODES[0],
    modes: MIDDLE_MODES,
  },
  {
    name: 'DP-3',
    id: 0x104,
    crtc: 0x14,
    drmCrtcId: 13,
    possibleCrtcs: [0x14],
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    mmWidth: 600,
    mmHeight: 340,
    connected: true,
    active: false,
    primary: false,
    mode: null,
    modes: INACTIVE_MODES,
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
    entry.width === width && entry.height === height && entry.clock === clock
  )
  return found?.id ?? 0
}

const set_crtc = (state, client, { crtc, mode: modeId = 0, outputs = [], x = 0, y = 0, rotation = 1 }) => {
  const body = [
    ...u32(crtc),
    ...u32(state.time),
    ...u32(state.time),
    ...i16(x),
    ...i16(y),
    ...u32(modeId),
    ...u16(rotation),
    ...u16(0),
    ...outputs.flatMap((id) => u32(id)),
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

const error_state = () => {
  const { state, client } = open_client()
  const records = layout_outputs()
  const calls = []
  state.hooks.ext.randr = {
    outputs: () => records,
    configure: (target, change) => {
      calls.push(change)
      return { ok: true, status: 0 }
    },
  }
  return { state, client, records, calls }
}

const expect_error = (state, client, params, code, value) => {
  const bytes = set_crtc(state, client, params)
  assert.equal(bytes[0], 0, 'an error packet')
  assert.equal(bytes[1], code)
  if (value !== undefined) assert.equal(view_of(bytes).getUint32(4, true), value)
}

export {
  error_state,
  expect_error,
  fake_configure,
  INACTIVE_MODES,
  layout_outputs,
  LEFT_MODES,
  major,
  MIDDLE_MODES,
  mode,
  mode_id,
  packets_of,
  parse_changes,
  parse_resources,
  relayout_screen,
  RIGHT_MODES,
  sequence_outputs,
  sequence_state,
  set_crtc,
  view_of,
}
