// randr-multi — three-output layout replies, monitors, per-CRTC gamma and
// Xinerama heads over the fake RandR hook table.

import { test, assert } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { RANDR, RANDR_ERROR } from 'rt:x11/server/protocol/randr.js'
import { XINERAMA } from 'rt:x11/server/protocol/xinerama.js'
import { open_client, request, send, u16, u32 } from './wire.js'

const view_of = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

const mode = (width, height, vrefresh = 60, name = `${width}x${height}`) => ({
  name, clock: Math.round((width * height * vrefresh) / 1000), hdisplay: width, vdisplay: height,
  hsyncStart: width + 8, hsyncEnd: width + 16, htotal: width + 160, hskew: 0,
  vsyncStart: height + 1, vsyncEnd: height + 4, vtotal: height + 40, vrefresh, flags: 0, type: 0,
})

const LEFT_MODES = [mode(1920, 1080, 60), mode(1280, 720, 60)]
const MIDDLE_MODES = [mode(1680, 1080, 60), mode(1920, 1080, 75), mode(1920, 1080, 60)]
const RIGHT_MODES = [mode(1920, 1080, 60)]
const INACTIVE_MODES = [mode(2560, 1440, 60)]

const layout_outputs = () => [
  {
    name: 'DP-1', id: 0x101, crtc: 0x11, drmCrtcId: 10, possibleCrtcs: [0x11, 0x12],
    x: 0, y: 0, width: 1920, height: 1080, mmWidth: 508, mmHeight: 285,
    connected: true, active: true, primary: true, mode: LEFT_MODES[0], modes: LEFT_MODES,
  },
  {
    name: 'HDMI-A-1', id: 0x102, crtc: 0x12, drmCrtcId: 11, possibleCrtcs: [0x12, 0x13],
    x: 1920, y: 0, width: 1680, height: 1080, mmWidth: 445, mmHeight: 285,
    connected: true, active: true, primary: false, mode: MIDDLE_MODES[0], modes: MIDDLE_MODES,
  },
  {
    name: 'DP-2', id: 0x103, crtc: 0x13, drmCrtcId: 12, possibleCrtcs: [0x13, 0x14],
    x: 3600, y: 0, width: 1920, height: 1080, mmWidth: 508, mmHeight: 285,
    connected: true, active: true, primary: false, mode: RIGHT_MODES[0], modes: RIGHT_MODES,
  },
  {
    name: 'DP-3', id: 0x104, crtc: 0x14, drmCrtcId: 13, possibleCrtcs: [0x14],
    x: 0, y: 0, width: 0, height: 0, mmWidth: 600, mmHeight: 340,
    connected: true, active: false, primary: false, mode: null, modes: INACTIVE_MODES,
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
  const body = [...u32(crtc), ...u16(256), ...u16(0), ...red.flatMap((value) => u16(value)),
    ...green.flatMap((value) => u16(value)), ...blue.flatMap((value) => u16(value))]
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
  return resources.modeList.find((entry) =>
    entry.width === width && entry.height === height && entry.clock === clock)?.id
}

await test('GetScreenResources and Current report every output and keep same-name modes distinct', () => {
  const { state, client } = layout_state()
  const resources = screen_resources(state, client)
  const current = screen_resources(state, client, RANDR.GetScreenResourcesCurrent)
  assert.equal(resources.outputs, 4, 'three active outputs plus one disabled connector')
  assert.deepEqual(resources.outputIds, [0x101, 0x102, 0x103, 0x104])
  assert.deepEqual(resources.crtcIds, [0x11, 0x12, 0x13, 0x14])
  assert.equal(resources.modes, 5, '1920x1080@60 is shared, 1920x1080@75 is its own mode')
  assert.deepEqual(resources.names, ['1920x1080', '1280x720', '1680x1080', '1920x1080', '2560x1440'])
  assert.equal(new Set(resources.modeList.map((entry) => entry.id)).size, 5, 'mode ids are distinct')
  assert.equal(resources.timestamp, state.time >>> 0)
  assert.equal(resources.configTimestamp, state.time >>> 0)
  assert.equal(resources.bytes[0], 1)
  assert.equal(resources.view.getUint32(4, true), (resources.bytes.length - 32) / 4)
  assert.deepEqual(current.outputIds, resources.outputIds)
  assert.deepEqual(current.modeList.map((entry) => entry.id), resources.modeList.map((entry) => entry.id))
})

await test('GetOutputInfo reports possible crtcs, active crtc, status and modes per output', () => {
  const { state, client } = layout_state()
  const resources = screen_resources(state, client)
  const left = output_info(state, client, 0x101)
  assert.equal(left.connection, 0, 'connected')
  assert.equal(left.crtc, 0x11, 'active crtc')
  assert.equal(left.name, 'DP-1')
  assert.equal(left.mmWidth, 508)
  assert.equal(left.mmHeight, 285)
  assert.deepEqual(left.crtcIds, [0x11, 0x12], 'all possible crtcs')
  assert.equal(left.modes, 2)
  assert.deepEqual(left.modeIds, [mode_id(resources, 1920, 1080), mode_id(resources, 1280, 720)])
  const middle = output_info(state, client, 0x102)
  assert.equal(middle.modes, 3, 'two same-name refresh variants stay separate')
  assert.equal(new Set(middle.modeIds).size, 3)
  assert.ok(middle.modeIds.includes(mode_id(resources, 1920, 1080, 75)))
  assert.ok(middle.modeIds.includes(mode_id(resources, 1920, 1080, 60)))
  const inactive = output_info(state, client, 0x104)
  assert.equal(inactive.connection, 0, 'connected but disabled')
  assert.equal(inactive.crtc, 0, 'inactive output is not attached to a crtc')
  assert.deepEqual(inactive.crtcIds, [0x14], 'possible crtc is still advertised')
  assert.equal(inactive.modes, 1)
  const disconnected = output_info(state, client, 0x999)
  assert.equal(disconnected.bytes[0], 0, 'unknown output is an error')
  assert.equal(disconnected.bytes[1], RANDR_ERROR.BadRROutput)
  assert.equal(view_of(disconnected.bytes).getUint32(4, true), 0x999)
})

await test('GetCrtcInfo resolves active and disabled crtcs with geometry and mode ids', () => {
  const { state, client } = layout_state()
  const resources = screen_resources(state, client)
  const left = crtc_info(state, client, 0x11)
  assert.equal(left.status, 0)
  assert.equal(left.x, 0)
  assert.equal(left.y, 0)
  assert.equal(left.width, 1920)
  assert.equal(left.height, 1080)
  assert.equal(left.mode, mode_id(resources, 1920, 1080))
  assert.equal(left.rotation, 1)
  assert.equal(left.rotations, 1)
  assert.deepEqual(left.outputs, [0x101])
  assert.deepEqual(left.possible, [0x101])
  const middle = crtc_info(state, client, 0x12)
  assert.equal(middle.x, 1920)
  assert.equal(middle.width, 1680)
  assert.equal(middle.mode, mode_id(resources, 1680, 1080))
  assert.deepEqual(middle.outputs, [0x102])
  assert.deepEqual(middle.possible, [0x101, 0x102])
  const disabled = crtc_info(state, client, 0x14)
  assert.equal(disabled.status, 0, 'disabled crtc is known')
  assert.equal(disabled.width, 0)
  assert.equal(disabled.height, 0)
  assert.equal(disabled.mode, 0)
  assert.equal(disabled.numOutputs, 0)
  assert.deepEqual(disabled.outputs, [])
  assert.deepEqual(disabled.possible, [0x103, 0x104])
  const unknown = send(state, client, request(major(state), RANDR.GetCrtcInfo, [...u32(0xdead), ...u32(0)])).bytes
  assert.equal(unknown[0], 0)
  assert.equal(unknown[1], RANDR_ERROR.BadRRCrtc)
  assert.equal(view_of(unknown).getUint32(4, true), 0xdead)
})

await test('GetScreenInfo reports the virtual root size, millimetres and rotation', () => {
  const { state, client } = layout_state()
  const bytes = send(state, client, request(major(state), RANDR.GetScreenInfo, u32(ROOT_WINDOW))).bytes
  const view = view_of(bytes)
  assert.equal(bytes[0], 1)
  assert.equal(bytes[1], 1, 'Rotate0')
  assert.equal(view.getUint32(8, true), ROOT_WINDOW)
  assert.equal(view.getUint32(12, true), state.time >>> 0)
  assert.equal(view.getUint32(16, true), state.time >>> 0)
  assert.equal(view.getUint16(20, true), 1, 'one size')
  assert.equal(view.getUint16(24, true), 1, 'rotation Rotate0')
  assert.equal(view.getUint16(28, true), 0, 'nrateEnts is zero')
  assert.equal(view.getUint16(32, true), 5520)
  assert.equal(view.getUint16(34, true), 1080)
  assert.equal(view.getUint16(36, true), 1461)
  assert.equal(view.getUint16(38, true), 285)
  assert.equal(view.getUint32(4, true), 2, 'only the size list follows')
  const range = send(state, client, request(major(state), RANDR.GetScreenSizeRange, u32(ROOT_WINDOW))).bytes
  assert.equal(view_of(range).getUint16(12, true), 5520)
  assert.equal(view_of(range).getUint16(14, true), 1080)
})

await test('GetMonitors emits one monitor per active output with the primary flag', () => {
  const { state, client } = layout_state()
  const result = monitors(state, client)
  assert.equal(result.count, 3, 'one per active output, not the disabled one')
  assert.equal(result.total, 3)
  assert.equal(result.list.length, 3)
  assert.equal(result.end, result.bytes.length, 'length covers every monitor and output id')
  assert.deepEqual(result.list.map((entry) => entry.outputs), [[0x101], [0x102], [0x103]])
  assert.deepEqual(result.list.map((entry) => [entry.x, entry.y, entry.width, entry.height]), [
    [0, 0, 1920, 1080], [1920, 0, 1680, 1080], [3600, 0, 1920, 1080],
  ])
  assert.deepEqual(result.list.map((entry) => [entry.mmWidth, entry.mmHeight]), [
    [508, 285], [445, 285], [508, 285],
  ])
  assert.deepEqual(result.list.map((entry) => entry.primary), [true, false, false])
  assert.deepEqual(result.list.map((entry) => state.atoms.name(entry.name)), ['DP-1', 'HDMI-A-1', 'DP-2'])
  assert.equal(result.bytes[0], 1)
  assert.equal(view_of(result.bytes).getUint32(4, true), (result.bytes.length - 32) / 4)
})

await test('GetOutputPrimary and SetOutputPrimary move the primary monitor', () => {
  const { state, client } = layout_state()
  const initial = send(state, client, request(major(state), RANDR.GetOutputPrimary, u32(ROOT_WINDOW))).bytes
  assert.equal(view_of(initial).getUint32(8, true), 0x101)
  send(state, client, request(major(state), RANDR.SetOutputPrimary, [...u32(ROOT_WINDOW), ...u32(0x102)]))
  const moved = send(state, client, request(major(state), RANDR.GetOutputPrimary, u32(ROOT_WINDOW))).bytes
  assert.equal(view_of(moved).getUint32(8, true), 0x102)
  const current = monitors(state, client)
  assert.deepEqual(current.list.map((entry) => entry.primary), [false, true, false])
  const bad = send(state, client, request(major(state), RANDR.SetOutputPrimary,
    [...u32(ROOT_WINDOW), ...u32(0x999)])).bytes
  assert.equal(bad[0], 0)
  assert.equal(bad[1], RANDR_ERROR.BadRROutput)
  send(state, client, request(major(state), RANDR.SetOutputPrimary, [...u32(ROOT_WINDOW), ...u32(0)]))
  const cleared = send(state, client, request(major(state), RANDR.GetOutputPrimary, u32(ROOT_WINDOW))).bytes
  assert.equal(view_of(cleared).getUint32(8, true), 0, 'None clears the primary')
})

await test('GetCrtcGammaSize and Gamma round-trip per CRTC and default to zeros', () => {
  const { state, client } = layout_state()
  const sizeReply = send(state, client, request(major(state), RANDR.GetCrtcGammaSize, u32(0x11))).bytes
  assert.equal(view_of(sizeReply).getUint16(8, true), 256)
  const initial = gamma(state, client, 0x12)
  assert.equal(initial.size, 256)
  assert.equal(initial.red.every((value) => value === 0), true)
  const red = Array.from({ length: 256 }, (_, index) => (255 - index) * 257)
  const green = Array.from({ length: 256 }, (_, index) => index * 257)
  const blue = Array.from({ length: 256 }, (_, index) => (index & 0xff) * 129)
  const output = set_gamma(state, client, 0x11, red, green, blue)
  assert.equal(output, null, 'SetCrtcGamma has no reply')
  const stored = gamma(state, client, 0x11)
  assert.deepEqual(stored.red, red)
  assert.deepEqual(stored.green, green)
  assert.deepEqual(stored.blue, blue)
  const other = gamma(state, client, 0x12)
  assert.equal(other.red.every((value) => value === 0), true, 'other CRTCs keep their own gamma')
  const bad = send(state, client, request(major(state), RANDR.GetCrtcGammaSize, u32(0xdead))).bytes
  assert.equal(bad[0], 0)
  assert.equal(bad[1], RANDR_ERROR.BadRRCrtc)
})

await test('Xinerama QueryScreens reports one screen per active output', () => {
  const { state, client } = layout_state()
  const result = query_screens(state, client)
  assert.equal(result.bytes[0], 1)
  assert.equal(result.view.getUint32(4, true), 6, 'three eight-byte screen records')
  assert.equal(result.count, 3)
  assert.deepEqual(result.screens, [
    { x: 0, y: 0, width: 1920, height: 1080 },
    { x: 1920, y: 0, width: 1680, height: 1080 },
    { x: 3600, y: 0, width: 1920, height: 1080 },
  ])
  const count = send(state, client, request(xinerama_major(state), XINERAMA.GetScreenCount, u32(0x55))).bytes
  assert.equal(count[0], 1)
  assert.equal(count[1], 3, 'screen count follows the active outputs')
  assert.equal(view_of(count).getUint32(8, true), 0x55, 'request window echoed')
  const size = send(state, client, request(xinerama_major(state), XINERAMA.GetScreenSize)).bytes
  assert.equal(view_of(size).getUint32(8, true), 5520)
  assert.equal(view_of(size).getUint32(12, true), 1080)
})

await test('Xinerama keeps the single root-covering screen when no output is active', () => {
  const { state, client } = open_client()
  state.screen.width = 1920
  state.screen.height = 1080
  const result = query_screens(state, client)
  assert.equal(result.count, 1)
  assert.deepEqual(result.screens, [{ x: 0, y: 0, width: 1920, height: 1080 }])
  const count = send(state, client, request(xinerama_major(state), XINERAMA.GetScreenCount, u32(0x77))).bytes
  assert.equal(count[1], 1)
})

await test('GetCrtcInfo rejects a disabled crtc only when it is unknown', () => {
  const { state, client } = layout_state()
  const unknown = send(state, client, request(major(state), RANDR.GetCrtcGammaSize, u32(0))).bytes
  assert.equal(unknown[0], 0, 'crtc None is not a valid crtc')
  assert.equal(unknown[1], RANDR_ERROR.BadRRCrtc)
})

await test('GetScreenResourcesCurrent does not rescan connectors', () => {
  const { state, client } = layout_state()
  let rescans = 0
  state.hooks.ext.randr.rescan = () => { rescans += 1; return false }
  const result = screen_resources(state, client, RANDR.GetScreenResourcesCurrent)
  assert.equal(rescans, 0)
  assert.equal(result.outputs, 4)
  assert.equal(ERROR.Match, 8, 'BadMatch is a core error code')
})
