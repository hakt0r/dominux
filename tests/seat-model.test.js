import { assert, test } from 'test:runner'
import {
  DEFAULT_PROFILE,
  DEFAULT_VT_MODE,
  normalize_config,
  normalize_seat,
  session_id,
  validate_config,
  validate_seat,
  VT_MODES,
} from '../src/seat/model.js'

const card = (path, connectors = [], shared = false) => ({ path, connectors, shared })

const base = (overrides = {}) => ({
  seats: {
    seat0: {
      display: 1,
      vt: 1,
      vtMode: 'handover',
      cards: [card('/dev/dri/card0', ['DP-1', 'HDMI-A-1'])],
      inputs: { seat: 'seat0', paths: [], names: [] },
      profile: 'dominux',
      dm: true,
      lease: null,
      ...overrides,
    },
  },
})

await test('normalize_seat fills defaults and trims fields', () => {
  const seat = normalize_seat('seat1', {
    cards: [{ path: ' /dev/dri/card1 ', connectors: [' HDMI-A-1 ', 'HDMI-A-1'] }],
  })
  assert.equal(seat.id, 'seat1')
  assert.equal(seat.display, null)
  assert.equal(seat.vt, null)
  assert.equal(seat.vtMode, DEFAULT_VT_MODE)
  assert.equal(seat.inputs.seat, 'seat1')
  assert.equal(seat.inputs.paths.length, 0)
  assert.equal(seat.profile, DEFAULT_PROFILE)
  assert.equal(seat.dm, true)
  assert.equal(seat.lease, null)
  assert.equal(seat.cards[0].path, '/dev/dri/card1')
  assert.deepEqual(seat.cards[0].connectors, ['HDMI-A-1'])
  assert.equal(seat.cards[0].shared, false)
})

await test('vt modes are explicit', () => {
  assert.deepEqual([...VT_MODES], ['handover', 'seat', 'none'])
})

await test('a valid multi-seat config validates and normalizes', () => {
  const raw = {
    seats: {
      seat0: {
        display: 1,
        vt: 1,
        vtMode: 'handover',
        cards: [card('/dev/dri/card0', ['DP-1'])],
        inputs: { seat: 'seat0', paths: ['/dev/input/event0'], names: ['Keyboard A'] },
      },
      seat1: {
        display: 2,
        vt: 2,
        vtMode: 'seat',
        cards: [card('/dev/dri/card1', ['HDMI-A-1'])],
        inputs: { seat: 'seat1', paths: ['/dev/input/event1'], names: ['Keyboard B'] },
        profile: 'minimal',
        dm: false,
      },
    },
  }
  const result = validate_config(raw)
  assert.ok(result.ok)
  assert.deepEqual(Object.keys(result.config.seats), ['seat0', 'seat1'])
  assert.equal(result.config.seats.seat1.vtMode, 'seat')
  assert.equal(result.config.seats.seat1.profile, 'minimal')
  assert.equal(result.config.seats.seat1.dm, false)
  assert.equal(session_id(result.config.seats.seat1), 'minimal-seat1-2')
})

await test('duplicate display and vt are rejected', () => {
  const result = validate_config({
    seats: {
      seat0: { display: 2, vt: 3, cards: [] },
      seat1: { display: 2, vt: 3, cards: [] },
    },
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('display 2')))
  assert.ok(result.errors.some((error) => error.includes('vt 3')))
})

await test('the same connector name is allowed only on different cards', () => {
  const distinct = validate_config({
    seats: {
      seat0: { cards: [card('/dev/dri/card0', ['HDMI-A-1'])] },
      seat1: { cards: [card('/dev/dri/card1', ['HDMI-A-1'])] },
    },
  })
  assert.equal(distinct.ok, true)
  const overlap = validate_config({
    seats: {
      seat0: { cards: [card('/dev/dri/card0', ['HDMI-A-1'])] },
      seat1: { cards: [card('/dev/dri/card0', ['HDMI-A-1'])], lease: { enabled: true } },
    },
  })
  assert.equal(overlap.ok, false)
  assert.ok(overlap.errors.some((error) => error.includes('connector /dev/dri/card0:HDMI-A-1')))
})

await test('input paths and names belong to at most one seat', () => {
  const result = validate_config({
    seats: {
      seat0: { inputs: { paths: ['/dev/input/event0'], names: ['Keyboard A'] } },
      seat1: { inputs: { paths: ['/dev/input/event0'], names: ['Keyboard A'] } },
    },
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('input path /dev/input/event0')))
  assert.ok(result.errors.some((error) => error.includes('input name Keyboard A')))
})

await test('sharing a card requires both lease and shared flag', () => {
  const no_lease = validate_config({
    seats: {
      seat0: { cards: [card('/dev/dri/card0', ['DP-1'], true)] },
      seat1: { cards: [card('/dev/dri/card0', ['HDMI-A-1'], true)] },
    },
  })
  assert.equal(no_lease.ok, false)
  assert.ok(no_lease.errors.some((error) => error.includes('without a lease')))
  const not_shared = validate_config({
    seats: {
      seat0: { cards: [card('/dev/dri/card0', ['DP-1'])], lease: true },
      seat1: { cards: [card('/dev/dri/card0', ['HDMI-A-1'])], lease: true },
    },
  })
  assert.equal(not_shared.ok, false)
  assert.ok(not_shared.errors.some((error) => error.includes('shared: true')))
  const leased = validate_config({
    seats: {
      seat0: { cards: [card('/dev/dri/card0', ['DP-1'], true)], lease: true },
      seat1: { cards: [card('/dev/dri/card0', ['HDMI-A-1'], true)], lease: { enabled: true } },
    },
  })
  assert.equal(leased.ok, true)
  assert.deepEqual(leased.config.seats.seat0.lease, { enabled: true })
})

await test('a shared card flag without a lease is rejected even for one seat', () => {
  const result = validate_config(base({ cards: [card('/dev/dri/card0', ['DP-1'], true)] }))
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('without a lease')))
})

await test('seat field types and values are checked', () => {
  const result = validate_config({
    seats: {
      'bad id': {
        display: -1,
        vt: 0,
        vtMode: 'mirror',
        cards: [card('/dev/sda', 'nope')],
        profile: '',
        dm: 'yes',
        lease: 'x',
      },
      seat1: { cards: [{ path: '/dev/dri/card0', connectors: ['ok', ''], shared: 'no' }, { path: '/dev/dri/card0' }] },
    },
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((error) => error.includes('seat id')))
  assert.ok(result.errors.some((error) => error.includes('display must be')))
  assert.ok(result.errors.some((error) => error.includes('vt must be')))
  assert.ok(result.errors.some((error) => error.includes('vtMode must be')))
  assert.ok(result.errors.some((error) => error.includes('path must be')))
  assert.ok(result.errors.some((error) => error.includes('connectors')))
  assert.ok(result.errors.some((error) => error.includes('shared must be')))
  assert.ok(result.errors.some((error) => error.includes('profile must be')))
  assert.ok(result.errors.some((error) => error.includes('dm must be')))
  assert.ok(result.errors.some((error) => error.includes('lease must be')))
  assert.ok(result.errors.some((error) => error.includes('repeats card')))
})

await test('validate_seat rejects malformed seats and missing seats config is rejected', () => {
  assert.equal(validate_seat('seat0', { display: 1 }).ok, true)
  assert.equal(validate_seat('seat0', { inputs: { seat: '', paths: 'x' } }).ok, false)
  assert.equal(validate_config({}).ok, false)
  assert.deepEqual(normalize_config({}).seats, {})
})
