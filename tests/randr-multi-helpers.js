// randr-multi — three-output layout replies, monitors, per-CRTC gamma and
// Xinerama heads over the fake RandR hook table.

import { ROOT_WINDOW } from '../src/server/state.js'
import { RANDR } from 'rt:x11/server/protocol/randr.js'
import { XINERAMA } from 'rt:x11/server/protocol/xinerama.js'
import { open_client, request, send, u16, u32 } from './wire.js'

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
const MIDDLE_MODES = [mode(1680, 1080, 60), mode(1920, 1080, 75), mode(1920, 1080, 60)]
const RIGHT_MODES = [mode(1920, 1080, 60)]
const INACTIVE_MODES = [mode(2560, 1440, 60)]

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
    possibleCrtcs: [0x12, 0x13],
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
    name: 'DP-2',
    id: 0x103,
    crtc: 0x13,
    drmCrtcId: 12,
    possibleCrtcs: [0x13, 0x14],
    x: 3600,
    y: 0,
    width: 1920,
    height: 1080,
    mmWidth: 508,
    mmHeight: 285,
    connected: true,
    active: true,
    primary: false,
    mode: RIGHT_MODES[0],
    modes: RIGHT_MODES,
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

const layout_state = () => {
  const { state, client } = open_client()
  const records = layout_outputs()
  state.hooks.ext.randr = { outputs: () => records }
  state.screen.width = 5520
  state.screen.height = 1080
  state.screen.mmWidth = 1461
  state.screen.mmHeight = 285
  return { state, client, records }
}

const major = (state) => state.byName.get('RANDR').major
const xinerama_major = (state) => state.byName.get('Xinerama').major

const screen_resources = (state, client, minor = RANDR.GetScreenResources) => {
  const bytes = send(state, client, request(major(state), minor, u32(ROOT_WINDOW))).bytes
  const view = view_of(bytes)
  const crtcs = view.getUint16(16, true)
  const outputs = view.getUint16(18, true)
  const modes = view.getUint16(20, true)
  const namesLength = view.getUint16(22, true)
  const modeBase = 32 + (crtcs + outputs) * 4
  let nameAt = modeBase + modes * 32
  const namesBase = nameAt
  const decoder = new TextDecoder()
  const modeList = []
  const nameList = []
  for (let index = 0; index < modes; index++) {
    const length = view.getUint16(modeBase + index * 32 + 26, true)
    const name = decoder.decode(bytes.subarray(nameAt, nameAt + length))
    nameAt += length
    nameList.push(name)
    modeList.push({
      id: view.getUint32(modeBase + index * 32, true),
      width: view.getUint16(modeBase + index * 32 + 4, true),
      height: view.getUint16(modeBase + index * 32 + 6, true),
      clock: view.getUint32(modeBase + index * 32 + 8, true),
      name,
    })
  }
  return {
    bytes,
    view,
    crtcs,
    outputs,
    modes,
    namesLength,
    timestamp: view.getUint32(8, true),
    configTimestamp: view.getUint32(12, true),
    crtcIds: Array.from({ length: crtcs }, (_, index) => view.getUint32(32 + index * 4, true)),
    outputIds: Array.from({ length: outputs }, (_, index) => view.getUint32(32 + (crtcs + index) * 4, true)),
    modeList,
    names: nameList,
    namesBase,
    namesEnd: nameAt,
  }
}

const output_info = (state, client, id) => {
  const bytes = send(state, client, request(major(state), RANDR.GetOutputInfo, [...u32(id), ...u32(0)])).bytes
  const view = view_of(bytes)
  if (bytes[0] === 0) return { bytes, view }
  const crtcs = view.getUint16(26, true)
  const modes = view.getUint16(28, true)
  const preferred = view.getUint16(30, true)
  const clones = view.getUint16(32, true)
  const nameLength = view.getUint16(34, true)
  const nameAt = 36 + (crtcs + modes + preferred + clones) * 4
  return {
    bytes,
    view,
    timestamp: view.getUint32(8, true),
    crtc: view.getUint32(12, true),
    mmWidth: view.getUint32(16, true),
    mmHeight: view.getUint32(20, true),
    connection: view.getUint8(24),
    crtcs,
    modes,
    nameLength,
    crtcIds: Array.from({ length: crtcs }, (_, index) => view.getUint32(36 + index * 4, true)),
    modeIds: Array.from({ length: modes }, (_, index) => view.getUint32(36 + (crtcs + index) * 4, true)),
    name: new TextDecoder().decode(bytes.subarray(nameAt, nameAt + nameLength)),
  }
}

const crtc_info = (state, client, id) => {
  const bytes = send(state, client, request(major(state), RANDR.GetCrtcInfo, [...u32(id), ...u32(0)])).bytes
  const view = view_of(bytes)
  const numOutputs = view.getUint16(28, true)
  const numPossible = view.getUint16(30, true)
  const possibleAt = 32 + numOutputs * 4
  return {
    bytes,
    view,
    status: bytes[1],
    timestamp: view.getUint32(8, true),
    x: view.getInt16(12, true),
    y: view.getInt16(14, true),
    width: view.getUint16(16, true),
    height: view.getUint16(18, true),
    mode: view.getUint32(20, true),
    rotation: view.getUint16(24, true),
    rotations: view.getUint16(26, true),
    numOutputs,
    numPossible,
    outputs: Array.from({ length: numOutputs }, (_, index) => view.getUint32(32 + index * 4, true)),
    possible: Array.from({ length: numPossible }, (_, index) => view.getUint32(possibleAt + index * 4, true)),
  }
}

const monitor_at = (bytes, at) => {
  const view = view_of(bytes)
  const numOutputs = view.getUint16(at + 6, true)
  return {
    name: view.getUint32(at, true),
    primary: bytes[at + 4] === 1,
    x: view.getInt16(at + 8, true),
    y: view.getInt16(at + 10, true),
    width: view.getUint16(at + 12, true),
    height: view.getUint16(at + 14, true),
    mmWidth: view.getUint32(at + 16, true),
    mmHeight: view.getUint32(at + 20, true),
    outputs: Array.from({ length: numOutputs }, (_, index) => view.getUint32(at + 24 + index * 4, true)),
    next: at + 24 + numOutputs * 4,
  }
}

const monitors = (state, client) => {
  const bytes = send(state, client, request(major(state), RANDR.GetMonitors, [...u32(ROOT_WINDOW), 1, 0, 0, 0])).bytes
  const view = view_of(bytes)
  const count = view.getUint32(12, true)
  const total = view.getUint32(16, true)
  const list = []
  let at = 32
  for (let index = 0; index < count; index++) {
    const entry = monitor_at(bytes, at)
    list.push(entry)
    at = entry.next
  }
  return { bytes, count, total, list, end: at }
}

const gamma = (state, client, crtc) => {
  const bytes = send(state, client, request(major(state), RANDR.GetCrtcGamma, u32(crtc))).bytes
  const view = view_of(bytes)
  const size = view.getUint16(8, true)
  const values = (offset) => Array.from({ length: size }, (_, index) => view.getUint16(32 + (offset + index) * 2, true))
  return { bytes, size, red: values(0), green: values(size), blue: values(size * 2) }
}

const set_gamma = (state, client, crtc, red, green, blue) => {
  const body = [
    ...u32(crtc),
    ...u16(256),
    ...u16(0),
    ...red.flatMap((value) => u16(value)),
    ...green.flatMap((value) => u16(value)),
    ...blue.flatMap((value) => u16(value)),
  ]
  return send(state, client, request(major(state), RANDR.SetCrtcGamma, body))
}

const query_screens = (state, client) => {
  const bytes = send(state, client, request(xinerama_major(state), XINERAMA.QueryScreens)).bytes
  const view = view_of(bytes)
  const count = view.getUint32(8, true)
  const screens = Array.from({ length: count }, (_, index) => {
    const at = 32 + index * 8
    return {
      x: view.getInt16(at, true),
      y: view.getInt16(at + 2, true),
      width: view.getUint16(at + 4, true),
      height: view.getUint16(at + 6, true),
    }
  })
  return { bytes, view, count, screens }
}

const mode_id = (resources, width, height, refresh = 60) => {
  const clock = Math.round((width * height * refresh) / 1000) * 1000
  return resources.modeList.find((entry) => entry.width === width && entry.height === height && entry.clock === clock)
    ?.id
}

export {
  crtc_info,
  gamma,
  INACTIVE_MODES,
  layout_outputs,
  layout_state,
  LEFT_MODES,
  major,
  MIDDLE_MODES,
  mode,
  mode_id,
  monitor_at,
  monitors,
  output_info,
  query_screens,
  RIGHT_MODES,
  screen_resources,
  set_gamma,
  view_of,
  xinerama_major,
}
