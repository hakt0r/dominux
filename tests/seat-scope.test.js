// seat-scope — server resource allowlists, explicit VT/vtMode config,
// hotplug/card scoping and VT mode separation.

import { assert, test } from 'test:runner'
import { merge_config, seat_env_hints } from '../src/config.js'
import { choose_driven, list_card_paths, merge_outputs, scope_card, scope_of } from '../src/backend/outputs.js'
import { pick_mode } from '../src/backend/drm.js'
import { route_drm_event } from '../src/backend/drm-drain.js'
import { DRM_EVENT_HOTPLUG } from '../src/backend/drm_common.js'
import { build_plan } from '../src/seat/plan.js'

const mode = (name, width, height) => ({
  name,
  clock: 0,
  hdisplay: width,
  vdisplay: height,
  vrefresh: 60,
  htotal: width + 160,
  vtotal: height + 40,
  hsyncStart: width + 8,
  hsyncEnd: width + 16,
  vsyncStart: height + 1,
  vsyncEnd: height + 4,
  flags: 0,
  type: 0,
})

const connector = (id, name, modes = [mode('1920x1080', 1920, 1080)]) => ({
  id,
  type: 0,
  typeId: 1,
  name,
  connected: true,
  mmWidth: 300,
  mmHeight: 200,
  crtcId: 0,
  modes,
  mode: pick_mode({ modes }),
  width: 1920,
  height: 1080,
  encoder: { encoderId: id + 100, crtcId: 0, possibleCrtcs: 0 },
})

const card = (index, connectors) => ({
  index,
  path: `/dev/dri/card${index}`,
  drm: {
    fd: 10 + index,
    resources: { crtcs: [40 + index], connectors: connectors.map((entry) => entry.id) },
    connectors,
  },
})

await test('seat environment hints fill the server scope when no flag or file overrides them', () => {
  const hints = seat_env_hints({
    DOMINUX_SEAT: 'seat1',
    DOMINUX_SEAT_CARDS: '/dev/dri/card1,/dev/dri/card2',
    DOMINUX_SEAT_OUTPUTS: 'HDMI-A-1,DP-2',
    DOMINUX_SEAT_INPUTS: '/dev/input/event4,Keyboard B',
    DOMINUX_SEAT_AUTH_DIR: '/run/dominux/seats/seat1/auth',
    DOMINUX_VT: '2',
    DOMINUX_VT_MODE: 'seat',
    DOMINUX_VT_ACTIVATE: '0',
    DOMINUX_DISPLAY: '/run/dominux/seats/seat1/display.json',
    DOMINUX_LEASE_FD: '9',
    DOMINUX_LEASE_SOCKET: '/run/dominux/seatd.sock',
    DOMINUX_SEAT_LEASE: '1',
  })
  assert.equal(hints.seat, 'seat1')
  assert.deepEqual(hints.cards, ['/dev/dri/card1', '/dev/dri/card2'])
  assert.deepEqual(hints.outputs, ['HDMI-A-1', 'DP-2'])
  assert.deepEqual(hints.inputs, ['/dev/input/event4', 'Keyboard B'])
  assert.equal(hints.vt, '2')
  assert.equal(hints.vtMode, 'seat')
  assert.equal(hints.autoActivate, false)
  assert.equal(hints.displayFile, '/run/dominux/seats/seat1/display.json')
  assert.equal(hints.leaseFd, 9)
  assert.equal(hints.leaseSocket, '/run/dominux/seatd.sock')
  assert.equal(hints.leaseRequested, true)

  const merged = merge_config({}, [], {
    DOMINUX_SEAT: 'seat1',
    DOMINUX_SEAT_CARDS: '/dev/dri/card1',
    DOMINUX_SEAT_OUTPUTS: 'HDMI-A-1',
    DOMINUX_SEAT_INPUTS: 'event4',
    DOMINUX_VT: '2',
    DOMINUX_VT_MODE: 'seat',
    DOMINUX_VT_ACTIVATE: '0',
    DOMINUX_LEASE_FD: '9',
    DOMINUX_DISPLAY: '/run/seat1/display.json',
    DOMINUX_SEAT_LEASE: '1',
  })
  assert.equal(merged.seat, 'seat1')
  assert.deepEqual(merged.cards, ['/dev/dri/card1'])
  assert.deepEqual(merged.outputs, ['HDMI-A-1'])
  assert.deepEqual(merged.input, ['event4'])
  assert.equal(merged.vt, 2)
  assert.equal(merged.vtMode, 'seat')
  assert.equal(merged.autoActivate, false)
  assert.equal(merged.leaseFd, 9)
  assert.equal(merged.leaseRequested, true)
  assert.equal(merged.displayFile, '/run/seat1/display.json')
})

await test('explicit flags and config allowlists override environment hints', () => {
  const merged = merge_config(
    { cards: ['/dev/dri/card0'], outputs: ['DP-1'], vt: 3, vtMode: 'handover', autoActivate: true },
    [
      '-cards',
      '/dev/dri/card2',
      '-outputs',
      'HDMI-A-1,DP-2',
      '-vt',
      '4',
      '-vt-mode',
      'none',
      '-no-auto-activate',
      '-lease-fd',
      '7',
      '-display-file',
      '/run/x/display.json',
    ],
    { DOMINUX_SEAT_CARDS: '/dev/dri/card9', DOMINUX_VT: '9', DOMINUX_VT_MODE: 'seat' },
  )
  assert.deepEqual(merged.cards, ['/dev/dri/card2'])
  assert.deepEqual(merged.outputs, ['HDMI-A-1', 'DP-2'])
  assert.equal(merged.vt, 4)
  assert.equal(merged.vtMode, 'none')
  assert.equal(merged.autoActivate, false)
  assert.equal(merged.leaseFd, 7)
  assert.equal(merged.displayFile, '/run/x/display.json')
  let thrown = null
  try {
    merge_config({}, ['-vt-mode', 'mirror'])
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof Error)
  assert.match(thrown.message, /unknown vt mode/)
})

await test('the plan carries autoActivate and never auto-activates a non-foreground seat', () => {
  const result = build_plan({
    seats: {
      seat1: {
        display: 2,
        vt: 2,
        vtMode: 'seat',
        autoActivate: false,
        cards: [{ path: '/dev/dri/card1', connectors: ['HDMI-A-1'] }],
      },
    },
  }, { roots: { stateDir: '/state', runDir: '/run' } })
  assert.ok(result.ok)
  const plan = result.plans[0]
  assert.equal(plan.server.env.XDG_VTNR, '2')
  assert.equal(plan.server.env.DOMINUX_VT_MODE, 'seat')
  assert.equal(plan.server.env.DOMINUX_VT_ACTIVATE, '0')
})

await test('card enumeration and output tables are filtered to the seat allowlist', async () => {
  const read = async () => [{ name: 'card0' }, { name: 'card1' }, { name: 'card2' }, { name: 'renderD128' }]
  assert.deepEqual(await list_card_paths({ read, allowed: ['/dev/dri/card1'] }), ['/dev/dri/card1'])
  assert.deepEqual(
    await list_card_paths({ read, preferred: '/dev/dri/card9', allowed: ['/dev/dri/card1'] }),
    ['/dev/dri/card1'],
    'a preferred card outside the allowlist is not added',
  )
  const cards = [
    card(0, [connector(10, 'DP-1'), connector(11, 'HDMI-A-1')]),
    card(1, [connector(12, 'DP-1'), connector(13, 'HDMI-A-2')]),
  ]
  const records = merge_outputs(cards, null, { cards: ['/dev/dri/card1'], outputs: ['DP-1'] })
  assert.deepEqual(records.map((record) => [record.cardIndex, record.name]), [[1, 'DP-1']])
  const scoped = scope_card(cards[0], scope_of({ outputs: ['HDMI-A-1'] }))
  assert.deepEqual(scoped.drm.connectors.map((entry) => entry.name), ['HDMI-A-1'])
  assert.deepEqual(scoped.drm.resources.connectors, [11])
  assert.equal(scope_card(cards[0], { cards: ['/dev/dri/card1'] }), null)

  const chosen = choose_driven(cards, { cards: ['/dev/dri/card1'], output: 'HDMI-A-2' })
  assert.equal(chosen.card.index, 1)
  assert.equal(chosen.connector.name, 'HDMI-A-2')
  assert.equal(choose_driven(cards, { cards: ['/dev/dri/card5'] }), null)
})

await test('hotplug events for cards outside the seat are ignored', () => {
  const backend = {
    drms: new Map([[0, card(0, [connector(10, 'DP-1')])]]),
    hotplugSchedule: new Map(),
    hotplugEvents: [],
  }
  const state = { backend, config: {} }
  assert.equal(route_drm_event(state, { type: DRM_EVENT_HOTPLUG, cardIndex: 1 }, { now: () => 10 }), false)
  assert.equal(backend.hotplugSchedule.size, 0)
  assert.equal(backend.hotplugEvents.length, 0)
  assert.equal(route_drm_event(state, { type: DRM_EVENT_HOTPLUG, cardIndex: 0 }, { now: () => 10 }), true)
  assert.equal(backend.hotplugSchedule.size, 1)
})
