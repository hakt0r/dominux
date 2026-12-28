// outputs-layout — pure multi-head layout, bounds, CRTC allocation and hotplug
// diffing over output records.

import { assert, test } from 'test:runner'
import { pick_mode } from '../src/backend/drm.js'
import { auto_layout, auto_place, layout_bounds } from '../src/backend/layout.js'
import { diff_outputs, merge_outputs, namespaced_id, pick_crtc } from '../src/backend/outputs.js'

const mode = (name, width, height, vrefresh = 60, flags = 0) => ({
  name,
  clock: Math.round((width * height * vrefresh) / 1000),
  hdisplay: width,
  vdisplay: height,
  htotal: width + 160,
  vtotal: height + 40,
  hsyncStart: width + 8,
  hsyncEnd: width + 16,
  vsyncStart: height + 1,
  vsyncEnd: height + 4,
  vrefresh,
  flags,
  type: 0,
})

const connector = (id, name, { connected = true, modes = [], crtcId = 0, possible = 0 } = {}) => ({
  id,
  type: 0,
  typeId: 1,
  name,
  connected,
  mmWidth: 300,
  mmHeight: 200,
  crtcId,
  modes,
  mode: pick_mode({ modes }),
  width: pick_mode({ modes })?.hdisplay ?? 0,
  height: pick_mode({ modes })?.vdisplay ?? 0,
  encoder: { encoderId: id + 100, crtcId, possibleCrtcs: possible },
})

const card = (index, connectors, crtcs) => ({
  index,
  path: `/dev/dri/card${index}`,
  drm: { resources: { crtcs }, connectors },
})

const durandal_cards = () => [
  card(0, [
    connector(10, 'eDP-1', { modes: [mode('1920x1080', 1920, 1080)], crtcId: 40 }),
    connector(11, 'DP-1', { modes: [mode('1920x1080', 1920, 1080)], crtcId: 41 }),
  ], [40, 41, 42]),
  card(1, [
    connector(12, 'HDMI-A-1', { modes: [mode('1680x1050', 1680, 1050)], crtcId: 30 }),
  ], [30]),
]

const by_name = (outputs, name) => outputs.find((output) => output.name === name)

await test('host3-like three outputs lay out left to right with a 5520x1080 root', () => {
  const cards = durandal_cards()
  const outputs = merge_outputs(cards)
  const primary = by_name(outputs, 'eDP-1')
  const layout = auto_layout(outputs, primary.id, pick_mode)
  const [left, middle, right] = layout.outputs
  assert.equal(left.name, 'eDP-1')
  assert.equal(left.active, true)
  assert.equal(left.primary, true)
  assert.equal(left.x, 0)
  assert.equal(left.y, 0)
  assert.equal(left.width, 1920)
  assert.equal(left.height, 1080)
  assert.equal(left.mode.name, '1920x1080')
  assert.equal(middle.name, 'DP-1')
  assert.equal(middle.x, 1920)
  assert.equal(middle.width, 1920)
  assert.equal(middle.primary, false)
  assert.equal(right.name, 'HDMI-A-1')
  assert.equal(right.x, 3840)
  assert.equal(right.width, 1680)
  assert.equal(right.height, 1050)
  assert.equal(layout.width, 5520)
  assert.equal(layout.height, 1080)
  assert.equal(layout.bounds.width, 5520)
  assert.equal(layout.bounds.height, 1080)
  assert.deepEqual(layout_bounds(layout.outputs), { x: 0, y: 0, width: 5520, height: 1080 })
})

await test('auto_layout order is deterministic regardless of input order', () => {
  const cards = durandal_cards()
  const outputs = merge_outputs(cards)
  const primary = by_name(outputs, 'eDP-1')
  const forward = auto_layout(outputs, primary.id, pick_mode)
  const reversed = auto_layout([...outputs].reverse(), primary.id, pick_mode)
  assert.deepEqual(
    reversed.outputs.map((output) => [output.name, output.x, output.y, output.primary]),
    forward.outputs.map((output) => [output.name, output.x, output.y, output.primary]),
  )
})

await test('auto_place puts a new output right of every enabled output', () => {
  const existing = [
    { x: 0, y: 0, width: 1920, height: 1080, active: true },
    { x: 1920, y: 0, width: 1920, height: 1080, active: true },
  ]
  const spot = auto_place(existing, { width: 1680, height: 1050 })
  assert.deepEqual(spot, { x: 3840, y: 0 })
  assert.deepEqual(auto_place(existing, { width: 1680, height: 1050 }, 16), { x: 3856, y: 0 })
  assert.deepEqual(auto_place([], { width: 1920, height: 1080 }), { x: 0, y: 0 })
  const primary_y = [{ x: 0, y: 120, width: 1920, height: 1080, active: true, primary: true }]
  assert.deepEqual(auto_place(primary_y, { width: 1280, height: 720 }), { x: 1920, y: 120 })
  const ignored = [
    { x: 0, y: 0, width: 1920, height: 1080, active: false },
    { x: 1920, y: 0, width: 100, height: 100, active: true },
  ]
  assert.deepEqual(auto_place(ignored, { width: 100, height: 100 }), { x: 2020, y: 0 })
})

await test('removing the middle output relayouts the remainder without overlap', () => {
  const outputs = merge_outputs(durandal_cards())
  const primary = by_name(outputs, 'eDP-1')
  const trimmed = outputs.filter((output) => output.name !== 'DP-1')
  const layout = auto_layout(trimmed, primary.id, pick_mode)
  assert.equal(layout.outputs.length, 2)
  const [left, right] = layout.outputs
  assert.equal(left.x, 0)
  assert.equal(right.name, 'HDMI-A-1')
  assert.equal(right.x, left.x + left.width)
  assert.ok(right.x >= left.width, 'the remaining output does not overlap')
  assert.equal(layout.width, 1920 + 1680)
  assert.equal(layout.height, 1080)
})

await test('disabled outputs keep their position but become inactive', () => {
  const outputs = merge_outputs(durandal_cards())
  const primary = by_name(outputs, 'eDP-1')
  const disabled = { ...outputs[1], connected: false, active: true, x: 77, y: 55 }
  const layout = auto_layout([primary, disabled], primary.id, pick_mode)
  const off = layout.outputs.find((output) => output.id === disabled.id)
  assert.equal(off.active, false)
  assert.equal(off.primary, false)
  assert.equal(off.x, 77)
  assert.equal(off.y, 55)
  assert.equal(layout.width, 1920)
  assert.equal(layout.height, 1080)
})

await test('primary selection moves the chosen output to the origin', () => {
  const outputs = merge_outputs(durandal_cards())
  const middle = by_name(outputs, 'DP-1')
  const layout = auto_layout(outputs, middle.id, pick_mode)
  const primary = layout.outputs.find((output) => output.primary === true)
  assert.equal(primary.id, middle.id)
  assert.equal(primary.x, 0)
  assert.equal(primary.y, 0)
  assert.equal(layout.outputs.filter((output) => output.primary).length, 1)
  const others = layout.outputs.filter((output) => output.id !== middle.id)
  assert.ok(others.every((output) => output.x >= primary.width), 'remaining outputs start right of primary')
  assert.notEqual(others[0].x, others[1].x, 'remaining outputs do not overlap')
  const by_name_primary = auto_layout(outputs, 'DP-1', pick_mode)
  assert.equal(by_name_primary.outputs.find((output) => output.primary).name, 'DP-1')
  const fallback = auto_layout(outputs, 999999, pick_mode)
  assert.equal(fallback.outputs[0].primary, true)
  assert.equal(fallback.outputs[0].x, 0)
})

await test('empty and all-disabled tables have an empty root', () => {
  assert.deepEqual(layout_bounds([]), { x: 0, y: 0, width: 0, height: 0 })
  const none = auto_layout([], null, pick_mode)
  assert.equal(none.outputs.length, 0)
  assert.equal(none.width, 0)
  assert.equal(none.height, 0)
  const disconnected = merge_outputs(durandal_cards()).map((output) => ({
    ...output,
    connected: false,
    active: true,
    x: 100,
    y: 200,
    width: 640,
    height: 480,
  }))
  const layout = auto_layout(disconnected, null, pick_mode)
  assert.ok(layout.outputs.every((output) => output.active === false && output.primary === false))
  assert.equal(layout.width, 0)
  assert.equal(layout.height, 0)
  assert.deepEqual(layout_bounds([{ x: 10, y: 20, width: 100, height: 100, active: false }]), {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  })
  assert.deepEqual(
    layout_bounds([
      { x: 100, y: 50, width: 200, height: 100, active: true },
      { x: 400, y: 150, width: 100, height: 50, active: true },
    ]),
    { x: 100, y: 50, width: 400, height: 150 },
  )
})

await test('pick_crtc allocates unused crtcs and respects possibleCrtcs', () => {
  const resources = { crtcs: [10, 11, 12] }
  const used = new Set([10])
  assert.equal(pick_crtc(connector(21, 'DP-1', { possible: 0b011 }), resources, used), 11)
  assert.ok(used.has(11), 'the allocated crtc is marked used')
  assert.equal(pick_crtc(connector(22, 'DP-2', { possible: 0b011 }), resources, used), 0, 'no allowed crtc is reused')
  assert.equal(pick_crtc(connector(23, 'DP-3', { possible: 0b100 }), resources, used), 12)
  assert.equal(pick_crtc(connector(24, 'DP-4'), resources, used), 0, 'no free crtc left')
  assert.equal(pick_crtc(connector(25, 'DP-5'), resources, new Set([12])), 10)
  assert.equal(pick_crtc(connector(26, 'DP-6', { connected: false }), resources, new Set()), 0)
  assert.equal(pick_crtc(connector(27, 'DP-7', { crtcId: 12 }), resources, new Set()), 12)
})

await test('merge_outputs never hands an active connector crtc to another', () => {
  const outputs = merge_outputs([
    card(0, [
      connector(21, 'DP-1', { modes: [mode('1920x1080', 1920, 1080)] }),
      connector(20, 'eDP-1', { modes: [mode('1920x1080', 1920, 1080)], crtcId: 10 }),
    ], [10, 11]),
  ])
  assert.equal(by_name(outputs, 'DP-1').drmCrtcId, 11)
  assert.equal(by_name(outputs, 'eDP-1').drmCrtcId, 10)
  assert.notEqual(by_name(outputs, 'DP-1').drmCrtcId, by_name(outputs, 'eDP-1').drmCrtcId)
  const restricted = merge_outputs([
    card(0, [
      connector(21, 'DP-1', { modes: [mode('1920x1080', 1920, 1080)], possible: 0b010 }),
      connector(22, 'DP-2', { modes: [mode('1920x1080', 1920, 1080)], possible: 0b010 }),
    ], [10, 11]),
  ])
  assert.equal(by_name(restricted, 'DP-1').drmCrtcId, 11, 'common crtc only')
  assert.equal(by_name(restricted, 'DP-2').drmCrtcId, 0, 'the used crtc is not shared')
})

await test('duplicate connector names across cards stay qualified and lay out uniquely', () => {
  const left = card(0, [connector(20, 'HDMI-A-1', { modes: [mode('1920x1080', 1920, 1080)], crtcId: 10 })], [10])
  const right = card(1, [connector(20, 'HDMI-A-1', { modes: [mode('1280x720', 1280, 720)], crtcId: 30 })], [30])
  const outputs = merge_outputs([left, right])
  assert.deepEqual(outputs.map((output) => output.name), ['0:HDMI-A-1', '1:HDMI-A-1'])
  assert.notEqual(outputs[0].id, outputs[1].id)
  const layout = auto_layout(outputs, outputs[0].id, pick_mode)
  assert.deepEqual(layout.outputs.map((output) => output.name), ['0:HDMI-A-1', '1:HDMI-A-1'])
  assert.equal(layout.outputs[0].x, 0)
  assert.equal(layout.outputs[1].x, 1920)
  assert.equal(layout.width, 1920 + 1280)
})

await test('merge_outputs accepts a layout, a list or an active map for multi-head', () => {
  const cards = durandal_cards()
  const outputs = merge_outputs(cards)
  const primary = by_name(outputs, 'eDP-1')
  const layout = auto_layout(outputs, primary.id, pick_mode)
  const merged = merge_outputs(cards, layout)
  assert.equal(merged.filter((output) => output.active).length, 3)
  assert.equal(by_name(merged, 'eDP-1').primary, true)
  assert.equal(by_name(merged, 'DP-1').x, 1920)
  assert.equal(by_name(merged, 'HDMI-A-1').x, 3840)
  assert.equal(by_name(merged, 'HDMI-A-1').width, 1680)
  const list = merge_outputs(cards, [
    { id: primary.id, x: 0, y: 0, primary: true },
    { id: by_name(outputs, 'DP-1').id, x: 1920, y: 0 },
  ])
  assert.equal(list.filter((output) => output.active).length, 2)
  assert.equal(by_name(list, 'eDP-1').primary, true)
  assert.equal(by_name(list, 'DP-1').mode.name, '1920x1080')
  assert.equal(by_name(list, 'HDMI-A-1').active, false)
  const mapped = merge_outputs(cards, {
    [primary.id]: { x: 0, primary: true },
    [by_name(outputs, 'DP-1').id]: { x: 1920 },
  })
  assert.equal(mapped.filter((output) => output.active).length, 2)
  assert.equal(by_name(mapped, 'DP-1').x, 1920)
})

await test('the legacy single chosen output keeps single-head behavior', () => {
  const cards = durandal_cards()
  const chosen = {
    cardIndex: 0,
    connectorId: 10,
    mode: mode('1280x720', 1280, 720),
    crtcId: 42,
  }
  const outputs = merge_outputs(cards, chosen)
  const selected = by_name(outputs, 'eDP-1')
  assert.equal(selected.active, true)
  assert.equal(selected.primary, true)
  assert.equal(selected.x, 0)
  assert.equal(selected.y, 0)
  assert.equal(selected.mode.name, '1280x720')
  assert.equal(selected.width, 1280)
  assert.equal(selected.height, 720)
  assert.equal(selected.drmCrtcId, 42)
  assert.equal(selected.crtc, namespaced_id(42, 0))
  assert.equal(outputs.filter((output) => output.active).length, 1)
  assert.equal(by_name(outputs, 'DP-1').active, false)
  assert.equal(by_name(outputs, 'HDMI-A-1').active, false)
})

await test('diff_outputs reports added, removed and changed identities', () => {
  const oldList = [
    {
      id: 1,
      name: 'eDP-1',
      cardIndex: 0,
      connectorId: 1,
      connected: true,
      active: true,
      primary: true,
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      crtc: 10,
      mode: mode('1920x1080', 1920, 1080),
      modes: [],
    },
    {
      id: 2,
      name: 'DP-1',
      cardIndex: 0,
      connectorId: 2,
      connected: true,
      active: true,
      primary: false,
      x: 1920,
      y: 0,
      width: 1280,
      height: 720,
      crtc: 11,
      mode: mode('1280x720', 1280, 720),
      modes: [],
    },
  ]
  const changed = { ...oldList[0], connected: false }
  const added = {
    id: 3,
    name: 'HDMI-A-1',
    cardIndex: 1,
    connectorId: 3,
    connected: true,
    active: false,
    primary: false,
    x: 0,
    y: 0,
    width: 0,
    height: 0,
    crtc: 30,
    mode: null,
    modes: [],
  }
  const diff = diff_outputs(oldList, [changed, added])
  assert.deepEqual(diff.added.map((output) => output.id), [3])
  assert.deepEqual(diff.removed.map((output) => output.id), [2])
  assert.deepEqual(diff.changed.map((output) => output.id), [1])
  assert.equal(oldList[0].connected, true, 'the inputs are not mutated')
  const same = diff_outputs(oldList, oldList)
  assert.equal(same.added.length, 0)
  assert.equal(same.removed.length, 0)
  assert.equal(same.changed.length, 0)
})
