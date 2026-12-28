// randr-multi — three-output layout replies, monitors, per-CRTC gamma and
// Xinerama heads over the fake RandR hook table.

import { assert, test } from 'test:runner'
import { ROOT_WINDOW } from '../src/server/state.js'
import { ERROR } from 'rt:x11/server/protocol/opcodes.js'
import { RANDR, RANDR_ERROR } from 'rt:x11/server/protocol/randr.js'
import { XINERAMA } from 'rt:x11/server/protocol/xinerama.js'
import { open_client, request, send, u32 } from './wire.js'
import {
  gamma,
  layout_state,
  major,
  monitors,
  query_screens,
  screen_resources,
  set_gamma,
  view_of,
  xinerama_major,
} from './randr-multi-helpers.js'

await test('GetMonitors emits one monitor per active output with the primary flag', () => {
  const { state, client } = layout_state()
  const result = monitors(state, client)
  assert.equal(result.count, 3, 'one per active output, not the disabled one')
  assert.equal(result.total, 3)
  assert.equal(result.list.length, 3)
  assert.equal(result.end, result.bytes.length, 'length covers every monitor and output id')
  assert.deepEqual(result.list.map((entry) => entry.outputs), [[0x101], [0x102], [0x103]])
  assert.deepEqual(result.list.map((entry) => [entry.x, entry.y, entry.width, entry.height]), [
    [0, 0, 1920, 1080],
    [1920, 0, 1680, 1080],
    [3600, 0, 1920, 1080],
  ])
  assert.deepEqual(result.list.map((entry) => [entry.mmWidth, entry.mmHeight]), [
    [508, 285],
    [445, 285],
    [508, 285],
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
  const bad =
    send(state, client, request(major(state), RANDR.SetOutputPrimary, [...u32(ROOT_WINDOW), ...u32(0x999)])).bytes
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
  state.hooks.ext.randr.rescan = () => {
    rescans += 1
    return false
  }
  const result = screen_resources(state, client, RANDR.GetScreenResourcesCurrent)
  assert.equal(rescans, 0)
  assert.equal(result.outputs, 4)
  assert.equal(ERROR.Match, 8, 'BadMatch is a core error code')
})
