// tray energy — sysfs fixtures only: no real /sys, no systemd-inhibit, no writes.

import { test, assert } from 'test:runner'
import { create_energy } from '../src/tray/energy/index.js'
import { eta_text, parse_power } from '../src/tray/energy/parse.js'
import { INHIBIT_ARGV, PROBE_ARGV } from '../src/tray/energy/commands.js'
import { GOVERNOR_PATH, GOVERNORS_PATH, PROFILE_PATH, PROFILES_PATH } from '../src/tray/energy/sysfs.js'

const POWER = '/sys/class/power_supply'
const DISCHARGING = {
  capacity: 87,
  status: 'Discharging',
  energy_now: 45_000_000,
  energy_full: 52_000_000,
  power_now: 12_000_000,
}

const supply = (name, fields) =>
  Object.fromEntries(Object.entries(fields).map(([field, value]) => [`${POWER}/${name}/${field}`, `${value}\n`]))

const paths = (...maps) => Object.assign({}, ...maps)

const reader_of = (values) => {
  const read = async () => {
    read.count += 1
    return values
  }
  read.count = 0
  return read
}

const fake_runner = ({ available = true } = {}) => {
  const calls = []
  const runner = async (argv, options = {}) => {
    calls.push({ argv, options })
    if (options.spawn === true) {
      return {
        kill: (signal) => {
          calls.push({ argv: ['kill'], options: { signal } })
        },
      }
    }
    return { ok: available, code: available ? 0 : 1, stdout: '', stderr: '' }
  }
  return { runner, calls }
}

const writer_of = (values) => {
  const writes = []
  const write = async (path, text) => {
    writes.push([path, text])
    values[path] = text
  }
  return { write, writes }
}

const all_items = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) => all_items(model).find((entry) => entry.action === action) ?? null
const item_of = (model, label) => all_items(model).find((entry) => entry.label === label) ?? null
const section_of = (model, title) => model.sections.find((entry) => entry.title === title) ?? null

const provider_of = (values, options = {}) => {
  const read = options.read ?? reader_of(values)
  const { runner, calls } = fake_runner(options)
  const { write, writes } = writer_of(values)
  const provider = create_energy({ read, runner, write: options.write ?? write })
  return { read, writes, calls, provider }
}

const refreshed = async (values, options = {}) => {
  const fixture = provider_of(values, options)
  await fixture.provider.refresh()
  return fixture
}

const POWER_FIXTURE = {
  [GOVERNOR_PATH]: 'powersave\n',
  [GOVERNORS_PATH]: 'performance powersave schedutil\n',
  [PROFILE_PATH]: 'balanced\n',
  [PROFILES_PATH]: 'low-power balanced performance\n',
}

test('discharging battery parses percent, power and ETA', () => {
  const { battery } = parse_power(paths(supply('BAT0', DISCHARGING)))
  assert.equal(battery.percent, 87)
  assert.equal(battery.charging, false)
  assert.equal(battery.discharging, true)
  assert.equal(battery.eta_seconds, 13_500)
  assert.equal(eta_text(battery), '3h 45m left')
  assert.equal(battery.energy_wh, 45)
  assert.equal(battery.energy_full_wh, 52)
  assert.equal(battery.power_w, 12)
})

test('provider exposes the idle battery element', async () => {
  const values = paths(supply('BAT0', DISCHARGING))
  const { provider } = await refreshed(values)
  assert.equal(provider.id, 'energy')
  assert.equal(provider.title, 'Energy')
  assert.equal(provider.interval, 10_000)
  assert.deepEqual(provider.element(), {
    text: 'bat 87',
    tone: 'good',
    title: '87% · discharging · 3h 45m left',
  })
})

test('charging battery counts up to full and marks the bar text', async () => {
  const values = paths(supply('BAT0', {
    capacity: 60,
    status: 'Charging',
    energy_now: 20_000_000,
    energy_full: 50_000_000,
    power_now: 10_000_000,
  }))
  const { provider } = await refreshed(values)
  const battery = parse_power(values).battery
  assert.equal(battery.full_seconds, 10_800)
  assert.equal(eta_text(battery), 'full in 3h')
  assert.equal(provider.element().text, 'bat 60+')
  assert.equal(provider.element().tone, 'good')
  const meter = all_items(provider.menu()).find((entry) => entry.kind === 'meter')
  assert.equal(meter.value, 0.6)
  assert.equal(meter.tone, 'good')
})

test('full battery has no ETA and no power reading', async () => {
  const values = paths(supply('BAT0', { capacity: 100, status: 'Full' }))
  const { provider } = await refreshed(values)
  assert.equal(provider.element().text, 'bat 100')
  assert.equal(provider.element().tone, 'good')
  assert.equal(provider.element().title, '100% · full')
})

test('no battery but AC renders ac', async () => {
  const values = paths(supply('AC', { online: 1 }))
  const { provider } = await refreshed(values)
  assert.equal(provider.element().text, 'ac')
  assert.equal(provider.element().tone, 'accent')
  assert.equal(provider.element().title, 'AC online')
  assert.equal(all_items(provider.menu()).some((entry) => entry.kind === 'meter'), false)
  assert.equal(item_of(provider.menu(), 'AC').trailing, 'online')
})

test('a missing power_now degrades to no ETA and keeps the percentage', async () => {
  const values = paths(supply('BAT0', { capacity: 55, status: 'Discharging', energy_now: 30_000_000 }))
  const { provider } = await refreshed(values)
  const { battery } = parse_power(values)
  assert.equal(battery.eta_seconds, null)
  assert.equal(provider.element().text, 'bat 55')
  assert.equal(provider.element().tone, 'good')
})

test('low charge is bad, mid charge warns', async () => {
  const low = paths(supply('BAT0', { capacity: 9, status: 'Discharging' }))
  const mid = paths(supply('BAT0', { capacity: 30, status: 'Discharging' }))
  assert.equal((await refreshed(low)).provider.element().tone, 'bad')
  assert.equal((await refreshed(mid)).provider.element().tone, 'warn')
})

test('multiple batteries aggregate by full capacity', async () => {
  const values = paths(
    supply('BAT0', {
      capacity: 50,
      status: 'Discharging',
      energy_now: 25_000_000,
      energy_full: 50_000_000,
      power_now: 5_000_000,
      cycle_count: 100,
    }),
    supply('BAT1', { capacity: 100, status: 'Full', energy_now: 30_000_000, energy_full: 30_000_000 }),
  )
  const { provider } = await refreshed(values)
  const { battery } = parse_power(values)
  assert.equal(battery.count, 2)
  assert.equal(battery.percent, 69)
  assert.equal(battery.status, 'discharging')
  assert.equal(battery.cycles, 100)
  assert.equal(eta_text(battery), '11h left')
  assert.equal(provider.element().text, 'bat 69')
})

test('an empty sysfs map still renders a dim element and a menu', async () => {
  const { provider } = await refreshed({}, { available: false })
  assert.equal(provider.element().text, 'bat --')
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.element().title, 'No power supply')
  const model = provider.menu()
  assert.equal(item_of(model, 'No battery detected').tone, 'dim')
  assert.equal(item_of(model, 'AC').trailing, 'not present')
  assert.equal(section_of(model, 'Power'), null)
})

test('menu exposes the charge meter, power toggles and radios', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const { provider } = await refreshed(values)
  const model = provider.menu()
  assert.equal(model.subtitle, '87% · discharging · 3h 45m left')

  const meter = all_items(model).find((entry) => entry.kind === 'meter')
  assert.deepEqual([meter.label, meter.value, meter.trailing, meter.tone], ['Charge', 0.87, '87%', 'good'])

  const power = section_of(model, 'Power').items
  assert.equal(power.length, 7)
  assert.equal(row_of(model, 'inhibit:toggle').checked, false)
  assert.equal(row_of(model, 'governor:powersave').checked, true)
  assert.equal(row_of(model, 'governor:performance').checked, false)
  assert.equal(row_of(model, 'governor:schedutil').label, 'Schedutil')
  assert.equal(row_of(model, 'profile:low-power').label, 'Low power')
  assert.equal(row_of(model, 'profile:balanced').checked, true)

  assert.equal(item_of(model, 'Energy').trailing, '45.0 / 52.0 Wh')
  assert.equal(item_of(model, 'Draw').trailing, '12.0 W')
  assert.equal(item_of(model, 'AC').trailing, 'not present')
})

test('a single known governor is shown but disabled', async () => {
  const values = paths(supply('BAT0', DISCHARGING), { [GOVERNOR_PATH]: 'powersave\n' })
  const { provider } = await refreshed(values)
  const radio = all_items(provider.menu()).find((entry) => entry.kind === 'radio')
  assert.equal(radio.label, 'Powersave')
  assert.equal(radio.checked, true)
  assert.equal(radio.disabled, true)
  assert.equal(radio.action, '')
})

test('governor and profile actions write the sysfs paths and re-read', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const fixture = await refreshed(values)
  const { provider, writes, read } = fixture
  assert.deepEqual(fixture.calls[0].argv, [...PROBE_ARGV])

  await provider.act('governor:performance')
  assert.deepEqual(writes, [[GOVERNOR_PATH, 'performance\n']])
  assert.equal(read.count, 2)
  assert.equal(row_of(provider.menu(), 'governor:performance').checked, true)

  await provider.act('profile:low-power')
  assert.deepEqual(writes[1], [PROFILE_PATH, 'low-power\n'])
  assert.equal(row_of(provider.menu(), 'profile:low-power').checked, true)
  assert.equal(read.count, 3)
})

test('an unknown choice becomes a bad label row instead of a throw', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const { provider, writes } = await refreshed(values)
  await provider.act('governor:turbo')
  assert.equal(writes.length, 0)
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'unknown choice: turbo')
  assert.equal(provider.element().text, 'bat 87')
})

test('a rejected write is reported in the menu', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const write = async () => {
    throw new Error('EACCES: permission denied')
  }
  const { provider } = await refreshed(values, { write })
  await provider.act('governor:performance')
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'EACCES: permission denied')
})

test('sleep inhibit spawns once, toggles the row and kills the child', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const { provider, calls } = await refreshed(values)

  await provider.act('inhibit:toggle')
  const spawn = calls.find((call) => call.options.spawn === true)
  assert.deepEqual(spawn.argv, [...INHIBIT_ARGV])
  assert.equal(row_of(provider.menu(), 'inhibit:toggle').checked, true)
  assert.equal(row_of(provider.menu(), 'inhibit:toggle').detail, 'blocking sleep and idle')

  await provider.act('inhibit:toggle')
  assert.ok(calls.some((call) => call.options.signal === 'SIGTERM'))
  assert.equal(row_of(provider.menu(), 'inhibit:toggle').checked, false)
  assert.equal(provider.element().text, 'bat 87')
})

test('without systemd the inhibit row hides and the action reports', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const { provider, calls } = await refreshed(values, { available: false })
  assert.equal(row_of(provider.menu(), 'inhibit:toggle'), null)
  assert.equal(section_of(provider.menu(), 'Power').items.length, 6)
  await provider.act('inhibit:toggle')
  assert.equal(calls.filter((call) => call.options.spawn === true).length, 0)
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'sleep inhibit unavailable')
})

test('a failing spawn is reported without a running inhibitor', async () => {
  const values = paths(supply('BAT0', DISCHARGING), POWER_FIXTURE)
  const read = reader_of(values)
  const runner = async (argv, options = {}) => {
    if (options.spawn === true) throw new Error('spawn failed')
    return { ok: true, code: 0, stdout: '', stderr: '' }
  }
  const provider = create_energy({ read, runner })
  await provider.refresh()
  await provider.act('inhibit:toggle')
  assert.equal(row_of(provider.menu(), 'inhibit:toggle').checked, false)
  const failure = all_items(provider.menu()).find((entry) => entry.kind === 'label' && entry.tone === 'bad')
  assert.equal(failure.label, 'spawn failed')
})
