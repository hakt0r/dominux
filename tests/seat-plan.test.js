import { assert, test } from 'test:runner'
import { build_plan } from '../src/seat/plan.js'

const card = (path, connectors = [], shared = false) => ({ path, connectors, shared })

const config = (overrides = {}) => ({
  seats: {
    seat0: {
      display: 1,
      vt: 1,
      vtMode: 'handover',
      cards: [card('/dev/dri/card0', ['DP-1', 'HDMI-A-1'])],
      inputs: { seat: 'seat0', paths: ['/dev/input/event0'], names: ['Keyboard A'] },
      profile: 'dominux',
      dm: true,
      lease: null,
      ...overrides.seat0,
    },
    seat1: {
      display: 2,
      vt: 2,
      vtMode: 'seat',
      cards: [card('/dev/dri/card1', ['HDMI-A-1'])],
      inputs: { seat: 'seat1', paths: ['/dev/input/event1'], names: [] },
      profile: 'minimal',
      dm: true,
      lease: null,
      ...overrides.seat1,
    },
  },
})

const roots = { stateDir: '/state', runDir: '/run' }

await test('build_plan produces deterministic per-seat paths and hints', () => {
  const result = build_plan(config(), { roots })
  assert.ok(result.ok)
  assert.deepEqual(result.plans.map((plan) => plan.id), ['seat0', 'seat1'])
  const [first, second] = result.plans
  assert.equal(first.sessionId, 'dominux-seat0-1')
  assert.equal(second.sessionId, 'minimal-seat1-2')
  assert.equal(first.paths.stateFile, '/run/seats/seat0.json')
  assert.equal(first.paths.displayFile, '/run/seats/seat0/display.json')
  assert.equal(first.paths.log, '/run/seats/seat0/dm-server.log')
  assert.equal(first.paths.authDir, '/run/seats/seat0/auth')
  assert.equal(first.paths.cookieRootPrefix, '/run/seats/seat0/auth/root-')
  assert.equal(first.paths.runtime, '/state/runtime/dominux-seat0-1')
  assert.equal(first.paths.serviceState, '/state/service/dominux-seat0-1')
  assert.equal(first.paths.logs, '/state/logs/dominux-seat0-1')
  assert.notEqual(first.paths.displayFile, second.paths.displayFile)
  assert.notEqual(first.paths.log, second.paths.log)
  assert.notEqual(first.paths.cookieRootPrefix, second.paths.cookieRootPrefix)
  assert.notEqual(first.paths.runtime, second.paths.runtime)
})

await test('plan carries cards, connectors, inputs, profile and lease hints', () => {
  const result = build_plan(
    config({
      seat0: { cards: [card('/dev/dri/card0', ['DP-1', 'HDMI-A-1'], true)], lease: true },
    }),
    { roots },
  )
  assert.ok(result.ok)
  const plan = result.plans[0]
  assert.equal(plan.profile, 'dominux')
  assert.deepEqual(plan.connectors, [
    { card: '/dev/dri/card0', name: 'DP-1' },
    { card: '/dev/dri/card0', name: 'HDMI-A-1' },
  ])
  assert.deepEqual(plan.inputs, { seat: 'seat0', paths: ['/dev/input/event0'], names: ['Keyboard A'] })
  assert.equal(plan.leaseRequired, true)
  assert.deepEqual(plan.lease, { enabled: true })
  assert.deepEqual(plan.server.argv, [
    '--',
    ':1',
    '-seat',
    'seat0',
    '-card',
    '/dev/dri/card0',
    '-output',
    'DP-1',
    '-output',
    'HDMI-A-1',
  ])
  assert.equal(plan.server.env.DISPLAY, ':1')
  assert.equal(plan.server.env.XDG_SEAT, 'seat0')
  assert.equal(plan.server.env.XDG_VTNR, '1')
  assert.equal(plan.server.env.DOMINUX_VT_MODE, 'handover')
  assert.equal(plan.server.env.DOMINUX_DISPLAY, '/run/seats/seat0/display.json')
  assert.equal(plan.server.env.DOMINUX_SEAT_LEASE, '1')
  assert.deepEqual(plan.session.argv, ['session', '--attach', ':1', '--session', 'dominux', '--seat', 'seat0'])
  assert.equal(plan.session.env.DOMINUX_SESSION_ID, 'dominux-seat0-1')
  assert.equal(plan.session.env.DOMINUX_RUNTIME_DIR, '/state/runtime/dominux-seat0-1')
})

await test('missing displays and VTs are assigned deterministically', () => {
  const raw = {
    seats: {
      seat2: { cards: [] },
      seat1: { cards: [] },
    },
  }
  const result = build_plan(raw, { roots })
  assert.ok(result.ok)
  assert.deepEqual(result.plans.map((plan) => plan.id), ['seat1', 'seat2'])
  assert.deepEqual(result.plans.map((plan) => plan.display), [1, 2])
  assert.deepEqual(result.plans.map((plan) => plan.vt), [1, 2])
})

await test('auto assignment skips probe-used, locked and explicit displays and VTs', () => {
  const raw = {
    seats: {
      seat0: { display: 3, vt: 4, cards: [] },
      seat1: { cards: [] },
      seat2: { cards: [] },
    },
  }
  const probe = {
    usedDisplays: [1],
    lockedDisplays: [2],
    usedVts: [1],
    states: [{ seat: 'old', display: 4, vt: 2 }],
  }
  const result = build_plan(raw, { roots, probe })
  assert.ok(result.ok)
  const plans = Object.fromEntries(result.plans.map((plan) => [plan.id, plan]))
  assert.equal(plans.seat0.display, 3)
  assert.equal(plans.seat0.vt, 4)
  assert.equal(plans.seat1.display, 5)
  assert.equal(plans.seat1.vt, 3)
  assert.equal(plans.seat2.display, 6)
  assert.equal(plans.seat2.vt, 5)
})

await test('explicit display or VT collisions with probe state are errors', () => {
  const raw = config({ seat0: { display: 1, vt: 1 }, seat1: { display: 2, vt: 2 } })
  const result = build_plan(raw, { roots, probe: { usedDisplays: [2], usedVts: [1] } })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('display :2')))
  assert.ok(result.errors.some((error) => error.includes('vt 1')))
})

await test('vtMode none leaves vt unassigned unless explicit', () => {
  const raw = {
    seats: {
      headless: { vtMode: 'none', cards: [] },
      other: { vtMode: 'none', vt: 7, cards: [] },
    },
  }
  const result = build_plan(raw, { roots })
  assert.ok(result.ok)
  const plans = Object.fromEntries(result.plans.map((plan) => [plan.id, plan]))
  assert.equal(plans.headless.vt, null)
  assert.equal(plans.headless.server.env.XDG_VTNR, undefined)
  assert.equal(plans.other.vt, 7)
  assert.equal(plans.other.server.env.XDG_VTNR, '7')
})

await test('auth hints feed the server and session argv/env without sharing roots', () => {
  const auth = {
    seat0: { root: '/run/seats/seat0/auth/root-aaa', user: '/run/seats/seat0/auth/user-aaa' },
    seat1: { root: '/run/seats/seat1/auth/root-bbb' },
  }
  const result = build_plan(config(), { roots, auth })
  assert.ok(result.ok)
  const [first, second] = result.plans
  assert.ok(first.server.argv.includes('/run/seats/seat0/auth/root-aaa'))
  assert.equal(first.server.env.XAUTHORITY, '/run/seats/seat0/auth/root-aaa')
  assert.equal(first.session.env.XAUTHORITY, '/run/seats/seat0/auth/user-aaa')
  assert.equal(second.server.env.XAUTHORITY, '/run/seats/seat1/auth/root-bbb')
  assert.equal(second.session.env.XAUTHORITY, undefined)
  const bad = build_plan(config(), { roots, auth: { seat0: { root: '' } } })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors[0].includes('auth root'))
})

await test('plan carries per-seat resource and auth hints in the server env', () => {
  const result = build_plan(config(), { roots })
  assert.ok(result.ok)
  const [first, second] = result.plans
  assert.equal(first.server.env.DOMINUX_SEAT_CARDS, '/dev/dri/card0')
  assert.equal(first.server.env.DOMINUX_SEAT_OUTPUTS, 'DP-1,HDMI-A-1')
  assert.equal(first.server.env.DOMINUX_SEAT_INPUTS, '/dev/input/event0,Keyboard A')
  assert.equal(first.server.env.DOMINUX_SEAT_AUTH_DIR, '/run/seats/seat0/auth')
  assert.equal(first.paths.cookieUserPrefix, '/run/seats/seat0/auth/user-')
  assert.equal(second.server.env.DOMINUX_SEAT_CARDS, '/dev/dri/card1')
  assert.equal(second.server.env.DOMINUX_SEAT_OUTPUTS, 'HDMI-A-1')
  assert.notEqual(first.server.env.DOMINUX_SEAT_AUTH_DIR, second.server.env.DOMINUX_SEAT_AUTH_DIR)
})

await test('invalid config and bad roots are returned as errors', () => {
  const invalid = build_plan({ seats: { seat0: { display: -1 } } }, { roots })
  assert.equal(invalid.ok, false)
  const bad_roots = build_plan(config(), { roots: { stateDir: '', runDir: '/run' } })
  assert.equal(bad_roots.ok, false)
  assert.ok(bad_roots.errors[0].includes('roots.stateDir'))
})

await test('default roots are the system runtime and state directories', () => {
  const result = build_plan(config())
  assert.ok(result.ok)
  assert.equal(result.plans[0].paths.stateFile, '/run/dominux/seats/seat0.json')
  assert.equal(result.plans[0].paths.runtime, '/var/lib/dominux/runtime/dominux-seat0-1')
})
