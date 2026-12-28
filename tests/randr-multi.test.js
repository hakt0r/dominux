// randr-multi — three-output layout replies, monitors, per-CRTC gamma and
// Xinerama heads over the fake RandR hook table.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { RANDR, RANDR_ERROR } from 'rt:x11/server/protocol/randr.js'
import { request, send, u32 } from './wire.js'
import {
  crtc_info,
  layout_state,
  major,
  mode,
  mode_id,
  output_info,
  screen_resources,
  view_of,
} from './randr-multi-helpers.js'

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
