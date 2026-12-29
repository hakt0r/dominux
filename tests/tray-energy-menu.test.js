// tray energy menu — pure row budgets over a plain state. No bus, no daemon:
// the menu must stay glanceable, and every expansion is capped.

import { assert, test } from 'test:runner'
import { menu_of } from '../src/tray/energy/menu.js'

const PROFILES = Object.freeze({
  available: true,
  source: 'daemon',
  active: 'balanced',
  readonly: false,
  profiles: Object.freeze([
    { id: 'power-saver', label: 'Power saver' },
    { id: 'balanced', label: 'Balanced' },
    { id: 'performance', label: 'Performance' },
  ]),
})

const battery = (overrides = {}) => ({
  percent: 87,
  state: 'discharging',
  rate_w: 12,
  voltage: 12,
  current: 1,
  energy_full: 52,
  energy_full_design: 60,
  health: 87,
  capacity: 86.7,
  wear: 13.3,
  cycles: 100,
  temperature: null,
  time_to_empty: 13_500,
  time_to_full: 0,
  ...overrides,
})

const logind = (overrides = {}) => ({
  available: true,
  can: { suspend: 'yes', hibernate: 'no', reboot: 'yes', poweroff: 'yes' },
  inhibitors: [],
  policy: {},
  ...overrides,
})

const state = (overrides = {}) => ({
  battery: battery(),
  on_battery: true,
  profiles: PROFILES,
  logind: logind(),
  inhibitors: [],
  sources: { upower: true, logind: true },
  expanded: '',
  pending: '',
  failure: '',
  inhibit_fd: null,
  ...overrides,
})

const flat = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) => flat(model).find((entry) => entry.action === action) ?? null
const item_of = (model, label) => flat(model).find((entry) => entry.label === label) ?? null
const section_of = (model, title) => model.sections.find((entry) => entry.title === title) ?? null
const actions_of = (model) => flat(model).map((entry) => entry.action)

test('the collapsed menu is eight rows in one glanceable order', () => {
  const model = menu_of(state())
  const rows = flat(model)
  assert.equal(model.subtitle, '87% · discharging · 3h 45m left')
  assert.equal(model.footer, undefined)
  assert.ok(rows.length <= 10, `collapsed menu, got ${rows.length} rows`)
  assert.deepEqual(rows.map((entry) => entry.label), [
    'Battery',
    'Health',
    'Power saver',
    'Balanced',
    'Performance',
    'Sleep inhibit',
    'Sleep & power',
    'Battery details',
  ])

  const meter = rows.find((entry) => entry.kind === 'meter')
  assert.deepEqual(
    [meter.label, meter.detail, meter.value, meter.trailing, meter.tone],
    ['Battery', 'discharging · battery · 12.0 W', 0.87, '87%', 'good'],
  )
  assert.equal(item_of(model, 'Health').detail, '87% · 13% wear · 100 cycles')

  const power = section_of(model, 'Power profile').items
  assert.deepEqual(power.map((entry) => entry.label), ['Power saver', 'Balanced', 'Performance'])
  assert.deepEqual(power.map((entry) => entry.checked), [false, true, false])
  assert.deepEqual(power.map((entry) => entry.trailing), ['', 'active', ''])

  assert.equal(row_of(model, 'sleep:inhibit:on').detail, '')
  assert.equal(row_of(model, 'sleep:inhibit:on').checked, false)
  assert.deepEqual(
    [row_of(model, 'energy:power').label, row_of(model, 'energy:power').more],
    ['Sleep & power', 'energy:power'],
  )
  assert.deepEqual(
    [row_of(model, 'energy:details').label, row_of(model, 'energy:details').more],
    ['Battery details', 'energy:details'],
  )

  const forbidden = ['Charge', 'Rate', 'Time', 'Power source', 'Capacity', 'Wear', 'Cycles', 'Voltage']
  assert.deepEqual(rows.filter((entry) => forbidden.includes(entry.label)), [])
  assert.equal(actions_of(model).some((action) => action.startsWith('power:')), false)
  assert.equal(item_of(model, 'dominux'), null)
})

test('Sleep & power adds at most five rows with real Can* states and Back', () => {
  const base = flat(menu_of(state())).length
  const model = menu_of(state({ expanded: 'power' }))
  const rows = flat(model)
  assert.ok(rows.length - base <= 5, `power expansion, got ${rows.length - base} rows`)
  const power_actions = ['power:suspend', 'power:hibernate', 'power:reboot', 'power:poweroff']
  assert.deepEqual(power_actions.map((action) => row_of(model, action).disabled), [false, true, false, false])
  assert.equal(row_of(model, 'power:hibernate').detail, 'unavailable (no)')
  assert.equal(row_of(model, 'power:poweroff').label, 'Power off')
  assert.equal(row_of(model, 'nav:back').label, 'Back')
  assert.equal(rows.filter((entry) => entry.action.startsWith('power:') || entry.action === 'nav:back').length, 5)
})

test('Battery details adds metrics, one compact inhibitor row and Back at most', () => {
  const inhibitors = [{ what: 'sleep', who: 'dominux', why: 'tray', mode: 'block', pid: 42 }]
  const base = flat(menu_of(state())).length
  const model = menu_of(state({ expanded: 'details', inhibitors }))
  const rows = flat(model)
  assert.ok(rows.length - base <= 5, `details expansion, got ${rows.length - base} rows`)
  assert.equal(item_of(model, 'Design / full').trailing, '60.0 Wh / 52.0 Wh')
  assert.equal(item_of(model, 'Voltage').trailing, '12.00 V')
  assert.equal(item_of(model, 'Current').trailing, '1.00 A')
  assert.equal(item_of(model, 'Temperature'), null)
  assert.deepEqual([item_of(model, 'dominux').detail, item_of(model, 'dominux').tone], ['tray', 'warn'])
  assert.equal(row_of(model, 'nav:back').label, 'Back')
})

test('temperature is a fourth metric when it is present and nothing competes', () => {
  const model = menu_of(state({ expanded: 'details', battery: battery({ temperature: 31 }) }))
  assert.equal(item_of(model, 'Temperature').trailing, '31.0 C')
  assert.equal(flat(model).filter((entry) => entry.action === 'nav:back').length, 1)
})

test('active inhibitors are capped at three and stay inside the five-row budget', () => {
  const inhibitors = [1, 2, 3, 4, 5].map((id) => ['sleep', `who${id}`, `why${id}`, 'block', 1000, id])
  const base = flat(menu_of(state())).length
  const rows = flat(menu_of(state({
    expanded: 'details',
    inhibitors: inhibitors.map((row) => ({
      what: row[0],
      who: row[1],
      why: row[2],
      mode: row[3],
      pid: row[5],
    })),
  })))
  assert.ok(rows.length - base <= 5, `details expansion, got ${rows.length - base} rows`)
  assert.deepEqual(rows.filter((entry) => entry.tone === 'warn').map((entry) => entry.label), ['who1', 'who2', 'who3'])
  assert.equal(rows.find((entry) => entry.label === 'who4'), undefined)
})

test('a confirmation is three rows, not a second screen', () => {
  const model = menu_of(state({ pending: 'poweroff' }))
  const rows = flat(model)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.map((entry) => entry.label), ['Power off now?', 'Power off', 'Cancel'])
  assert.equal(item_of(model, 'Power off now?').tone, 'warn')
  assert.equal(row_of(model, 'power:confirm:poweroff').label, 'Power off')
  assert.equal(row_of(model, 'nav:back').label, 'Cancel')
})

test('no battery keeps the same shape with a dim UPower explanation', () => {
  const model = menu_of(state({
    battery: null,
    on_battery: null,
    profiles: { available: false, source: 'none', active: '', readonly: true, profiles: [] },
    logind: logind({ available: false, can: {} }),
    sources: { upower: false, logind: false },
  }))
  const rows = flat(model)
  assert.ok(rows.length <= 10, `collapsed menu, got ${rows.length} rows`)
  assert.deepEqual([item_of(model, 'Battery').detail, item_of(model, 'Battery').tone], ['UPower unavailable', 'bad'])
  assert.equal(item_of(model, 'Health'), null)
  assert.equal(row_of(model, 'sleep:inhibit:on').disabled, true)
  assert.equal(row_of(model, 'energy:power').label, 'Sleep & power')
  assert.equal(row_of(model, 'energy:details').label, 'Battery details')
})

test('profiles and governors both render with active markers and one section each', () => {
  const governors = {
    available: true,
    source: 'sysfs',
    active: 'powersave',
    governors: [
      { id: 'performance', label: 'Performance' },
      { id: 'powersave', label: 'Powersave' },
    ],
    policies: [{ policy: 'policy0', active: 'powersave' }],
    readonly: false,
    error: '',
  }
  const model = menu_of(state({ governors }))
  assert.deepEqual(model.sections.map((entry) => entry.title), [
    '',
    'Power profile',
    'CPU governor',
    '',
  ])
  assert.ok(section_of(model, 'Power profile').items.some((entry) => entry.action === 'profile:performance'))
  const governor = section_of(model, 'CPU governor').items
  assert.deepEqual(governor.map((entry) => [entry.label, entry.checked, entry.action, entry.trailing]), [
    ['Performance', false, 'governor:performance', ''],
    ['Powersave', true, 'governor:powersave', 'active'],
  ])
})

test('a read-only sysfs profile or governor is disabled with a root hint', () => {
  const model = menu_of(state({
    profiles: {
      available: true,
      source: 'sysfs',
      active: 'balanced',
      readonly: true,
      profiles: [{ id: 'balanced', label: 'Balanced' }, { id: 'performance', label: 'Performance' }],
    },
    governors: {
      available: true,
      source: 'sysfs',
      active: 'powersave',
      governors: [{ id: 'powersave', label: 'Powersave' }],
      policies: [{ policy: 'policy0', active: 'powersave' }],
      readonly: true,
      error: '',
    },
  }))
  assert.equal(row_of(model, 'profile:performance'), null)
  const profile = section_of(model, 'Power profile').items.find((entry) => entry.label === 'Performance')
  assert.deepEqual([profile.disabled, profile.detail, profile.action], [true, 'read-only (root required)', ''])
  const governor = section_of(model, 'CPU governor').items[0]
  assert.deepEqual([governor.disabled, governor.detail, governor.action], [true, 'read-only (root required)', ''])
})

test('mixed cpufreq policies explain the missing active governor', () => {
  const model = menu_of(state({
    governors: {
      available: true,
      source: 'sysfs',
      active: '',
      governors: [
        { id: 'performance', label: 'Performance' },
        { id: 'powersave', label: 'Powersave' },
      ],
      policies: [{ policy: 'policy0', active: 'performance' }, { policy: 'policy1', active: 'powersave' }],
      readonly: false,
      error: '',
    },
  }))
  const governor = section_of(model, 'CPU governor').items
  assert.deepEqual([governor[0].label, governor[0].detail, governor[0].tone], [
    'Mixed governors',
    'policies differ',
    'warn',
  ])
  assert.equal(governor.slice(1).some((entry) => entry.checked === true), false)
})
