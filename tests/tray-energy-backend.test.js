// tray energy backend — UPower, logind and the read-only sysfs fallbacks are
// asserted as pure records and exact D-Bus requests.

import { assert, test } from 'test:runner'
import { read_upower, watch_upower } from '../src/tray/energy/backend.js'
import {
  acquire_inhibit,
  call_power,
  can_do,
  read_logind,
  release_inhibit,
  watch_sleep,
} from '../src/tray/energy/logind.js'
import { battery_tone, device_of, external_power, state_name, summarize, time_text } from '../src/tray/energy/model.js'
import { read_charge_threshold, read_platform_profile } from '../src/tray/energy/sysfs.js'

const UPOWER = 'org.freedesktop.UPower'
const UPOWER_PATH = '/org/freedesktop/UPower'
const DEVICE_IFACE = 'org.freedesktop.UPower.Device'
const DEVICES = '/org/freedesktop/UPower/devices'
const BATTERY = `${DEVICES}/battery_BAT0`
const DISPLAY = `${DEVICES}/DisplayDevice`
const LOGIND = 'org.freedesktop.login1'
const LOGIND_PATH = '/org/freedesktop/login1'
const LOGIND_IFACE = 'org.freedesktop.login1.Manager'

const create_bus = ({ properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  return {
    calls,
    async call(request) {
      calls.push(request)
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      const value = properties.get(`${request.interface}|${request.path}`)
      return value === undefined ? new Error(`fake: no properties for ${request.path}`) : value
    },
    on(rule, handler) {
      calls.push({ ...rule, member: `on:${rule.member}` })
      return () => {}
    },
  }
}

const properties_of = (entries) => new Map(Object.entries(entries))

const battery = (overrides = {}) =>
  device_of(
    BATTERY,
    properties_of({
      Type: 2,
      State: 2,
      Percentage: 50,
      Energy: 25,
      EnergyFull: 50,
      EnergyFullDesign: 60,
      EnergyRate: -5,
      Voltage: 10,
      TimeToEmpty: 0,
      TimeToFull: 0,
      Capacity: 83.333,
      CycleCount: 100,
      WarningLevel: 1,
      IsPresent: true,
      ...overrides,
    }),
  )

test('device_of reads every UPower property it documents', () => {
  const device = device_of(
    BATTERY,
    properties_of({
      Type: 2,
      State: 1,
      Percentage: 60,
      Energy: 20,
      EnergyFull: 50,
      EnergyFullDesign: 60,
      EnergyRate: 10,
      Voltage: 12,
      TimeToEmpty: 0,
      TimeToFull: 10_800,
      Capacity: 83,
      CycleCount: 321,
      HealthPercentage: 84,
      WarningLevel: 2,
      IsPresent: true,
      IsRechargeable: true,
      IconName: 'battery-good-charging',
      Model: 'Pack',
      NativePath: '/sys/class/power_supply/BAT0',
      ChargeControlEndThreshold: 80,
      Temperature: 31.5,
    }),
  )
  assert.deepEqual(
    [
      device.state,
      device.percentage,
      device.energy,
      device.energy_full,
      device.energy_full_design,
      device.energy_rate,
      device.voltage,
      device.time_to_empty,
      device.time_to_full,
      device.capacity,
      device.cycles,
      device.health,
      device.warning_level,
      device.present,
      device.rechargeable,
      device.icon,
      device.model,
      device.native_path,
      device.threshold,
      device.temperature,
    ],
    [
      1,
      60,
      20,
      50,
      60,
      10,
      12,
      null,
      10_800,
      83,
      321,
      84,
      2,
      true,
      true,
      'battery-good-charging',
      'Pack',
      '/sys/class/power_supply/BAT0',
      80,
      31.5,
    ],
  )
})

test('a display device supplies the aggregate truth', () => {
  const display = device_of(
    DISPLAY,
    properties_of({
      Type: 2,
      State: 2,
      Percentage: 87,
      Energy: 45,
      EnergyFull: 52,
      EnergyFullDesign: 60,
      EnergyRate: -12,
      Voltage: 12,
      TimeToEmpty: 13_500,
      TimeToFull: 0,
      Capacity: 86.6667,
      CycleCount: 100,
      HealthPercentage: 87,
      WarningLevel: 1,
      IsPresent: true,
      NativePath: '/sys/class/power_supply/BAT0',
    }),
  )
  const summary = summarize([battery(), display], display)
  assert.equal(summary.percent, 87)
  assert.equal(summary.state, 'discharging')
  assert.equal(summary.rate, -12)
  assert.equal(summary.rate_w, 12)
  assert.equal(summary.current, 1)
  assert.equal(summary.time_to_empty, 13_500)
  assert.equal(summary.time_to_full, null)
  assert.equal(summary.capacity, 86.6667)
  assert.equal(summary.wear, 100 - 86.6667)
  assert.equal(summary.health, 87)
  assert.equal(summary.cycles, 100)
})

test('multiple batteries aggregate by full capacity when there is no display', () => {
  const second = device_of(
    `${DEVICES}/battery_BAT1`,
    properties_of({
      Type: 2,
      State: 4,
      Percentage: 100,
      Energy: 30,
      EnergyFull: 30,
      EnergyFullDesign: 40,
      EnergyRate: 0,
      Voltage: 10,
      CycleCount: 50,
      IsPresent: true,
    }),
  )
  const summary = summarize([battery(), second], null)
  assert.equal(summary.count, 2)
  assert.equal(summary.percent, 69)
  assert.equal(summary.state, 'discharging')
  assert.equal(summary.energy, 55)
  assert.equal(summary.energy_full, 80)
  assert.equal(summary.energy_full_design, 100)
  assert.equal(summary.capacity, 80)
  assert.equal(summary.cycles, 150)
  assert.equal(summary.rate_w, 5)
  assert.equal(summary.current, 0.5)
})

test('time text uses the state and never renders a negative duration', () => {
  const discharging = { state: 'discharging', time_to_empty: 13_500, time_to_full: 0 }
  const charging = { state: 'charging', time_to_empty: 0, time_to_full: 3_600 }
  assert.equal(time_text(discharging), '3h 45m left')
  assert.equal(time_text(charging), 'full in 1h')
  assert.equal(time_text({ state: 'discharging', time_to_empty: 0, time_to_full: 0 }), '')
  assert.equal(time_text({ state: 'discharging', time_to_empty: -30, time_to_full: 0 }), '')
  assert.equal(time_text({ state: 'full', time_to_empty: 100, time_to_full: 100 }), '')
  assert.equal(time_text(null), '')
})

test('battery tone follows state, warning level and percentage', () => {
  assert.equal(battery_tone(null), 'dim')
  assert.equal(battery_tone({ percent: null, state: 'unknown', warning_level: 0 }), 'dim')
  assert.equal(battery_tone({ percent: 5, state: 'charging', warning_level: 0 }), 'good')
  assert.equal(battery_tone({ percent: 10, state: 'discharging', warning_level: 0 }), 'bad')
  assert.equal(battery_tone({ percent: 30, state: 'discharging', warning_level: 0 }), 'warn')
  assert.equal(battery_tone({ percent: 90, state: 'discharging', warning_level: 0 }), 'good')
  assert.equal(battery_tone({ percent: 90, state: 'discharging', warning_level: 3 }), 'warn')
  assert.equal(battery_tone({ percent: 90, state: 'discharging', warning_level: 4 }), 'bad')
})

test('external power prefers UPower OnBattery and falls back to the state', () => {
  assert.equal(external_power(null, false), true)
  assert.equal(external_power(null, true), false)
  assert.equal(external_power({ state: 'charging' }, null), true)
  assert.equal(external_power({ state: 'discharging' }, null), false)
  assert.equal(external_power({ state: 'full' }, null), null)
})

test('read_upower enumerates devices and resolves the display device', async () => {
  const properties = new Map([
    [`${UPOWER}|${UPOWER_PATH}`, properties_of({ OnBattery: true })],
    [`${DEVICE_IFACE}|${BATTERY}`, properties_of({ Type: 2, State: 2, Percentage: 50 })],
    [`${DEVICE_IFACE}|${DISPLAY}`, properties_of({ Type: 2, State: 2, Percentage: 60 })],
  ])
  const replies = new Map([
    [`${UPOWER}.EnumerateDevices`, () => [[BATTERY, DISPLAY]]],
    [`${UPOWER}.GetDisplayDevice`, () => [DISPLAY]],
  ])
  const bus = create_bus({ properties, replies })
  const upower = await read_upower(bus)
  assert.equal(upower.available, true)
  assert.equal(upower.on_battery, true)
  assert.equal(upower.devices.length, 2)
  assert.equal(upower.display.path, DISPLAY)
  assert.equal(upower.display.percentage, 60)
  const calls = bus.calls.filter((call) => call.member === 'GetAll')
  assert.ok(calls.some((call) => call.path === UPOWER_PATH && call.interface === UPOWER))
  assert.ok(calls.some((call) => call.path === BATTERY && call.interface === DEVICE_IFACE))
})

test('read_upower reports an Error when UPower is absent', async () => {
  const upower = await read_upower(create_bus())
  assert.deepEqual(upower, {
    available: false,
    devices: [],
    display: null,
    on_battery: null,
    error: 'fake: no reply for EnumerateDevices',
  })
})

test('watch_upower matches PropertiesChanged below the device namespace', () => {
  const bus = create_bus()
  const stop = watch_upower(bus, () => null)
  assert.deepEqual(bus.calls[0], {
    type: 'signal',
    path_namespace: DEVICES,
    interface: 'org.freedesktop.DBus.Properties',
    member: 'on:PropertiesChanged',
  })
  assert.equal(typeof stop, 'function')
})

test('read_logind reads Can*, policy and active inhibitors', async () => {
  const properties = new Map([
    [
      `${LOGIND_IFACE}|${LOGIND_PATH}`,
      properties_of({
        HandleLidSwitch: 'suspend',
        HandleLidSwitchExternalPower: 'ignore',
        HandlePowerKey: 'poweroff',
      }),
    ],
  ])
  const replies = new Map([
    [`${LOGIND_IFACE}.CanSuspend`, () => ['yes']],
    [`${LOGIND_IFACE}.CanHibernate`, () => ['na']],
    [`${LOGIND_IFACE}.CanPowerOff`, () => ['challenge']],
    [`${LOGIND_IFACE}.CanReboot`, () => ['yes']],
    [`${LOGIND_IFACE}.ListInhibitors`, () => [[['sleep:idle', 'app', 'why', 'delay', 1000, 77]]]],
  ])
  const logind = await read_logind(create_bus({ properties, replies }))
  assert.equal(logind.available, true)
  assert.deepEqual(logind.can, { suspend: 'yes', hibernate: 'na', poweroff: 'challenge', reboot: 'yes' })
  assert.equal(can_do(logind, 'suspend'), true)
  assert.equal(can_do(logind, 'hibernate'), false)
  assert.equal(can_do(logind, 'poweroff'), false)
  assert.deepEqual(logind.policy, { lid: 'suspend', lid_external: 'ignore', power_key: 'poweroff' })
  assert.deepEqual(logind.inhibitors, [
    { what: 'sleep:idle', who: 'app', why: 'why', mode: 'delay', uid: 1000, pid: 77 },
  ])
})

test('read_logind marks the service unavailable when its properties fail', async () => {
  const logind = await read_logind(create_bus())
  assert.equal(logind.available, false)
  assert.equal(logind.error, 'logind unavailable')
  assert.deepEqual(logind.can, { suspend: 'na', hibernate: 'na', poweroff: 'na', reboot: 'na' })
  assert.deepEqual(logind.inhibitors, [])
})

test('call_power sends the interactive boolean and rejects unknown actions', async () => {
  const replies = new Map([[`${LOGIND_IFACE}.Suspend`, () => []]])
  const bus = create_bus({ replies })
  assert.equal(await call_power(bus, 'suspend'), null)
  assert.deepEqual(bus.calls[0], {
    destination: LOGIND,
    path: LOGIND_PATH,
    interface: LOGIND_IFACE,
    member: 'Suspend',
    signature: 'b',
    body: [false],
  })
  assert.equal((await call_power(bus, 'sleep')).message, 'unknown power action: sleep')
})

test('acquire_inhibit sends what, who, why and mode', async () => {
  const replies = new Map([[`${LOGIND_IFACE}.Inhibit`, () => [7]]])
  const bus = create_bus({ replies })
  assert.equal(await acquire_inhibit(bus), 7)
  assert.deepEqual(bus.calls[0], {
    destination: LOGIND,
    path: LOGIND_PATH,
    interface: LOGIND_IFACE,
    member: 'Inhibit',
    signature: 'ssss',
    body: ['sleep', 'dominux', 'dominux power panel', 'block'],
  })
  const empty = new Map([[`${LOGIND_IFACE}.Inhibit`, () => []]])
  const missing = await acquire_inhibit(create_bus({ replies: empty }))
  assert.equal(missing.message, 'logind: Inhibit returned no descriptor')
})

test('release_inhibit closes the descriptor and surfaces failures', async () => {
  const seen = []
  assert.equal(await release_inhibit(7, (fd) => seen.push(fd)), null)
  assert.deepEqual(seen, [7])
  const error = await release_inhibit(7, () => new Error('close failed'))
  assert.equal(error.message, 'close failed')
  assert.equal(await release_inhibit(null, () => null), null)
})

test('watch_sleep matches PrepareForSleep on the manager', () => {
  const bus = create_bus()
  watch_sleep(bus, () => null)
  assert.deepEqual(bus.calls[0], {
    type: 'signal',
    path: LOGIND_PATH,
    interface: LOGIND_IFACE,
    member: 'on:PrepareForSleep',
  })
})

test('the sysfs fallbacks are read-only and bounded', async () => {
  const reader = (text) => async () => text
  assert.equal(await read_charge_threshold('/sys/class/power_supply/BAT0', reader('80\n')), 80)
  assert.equal(await read_charge_threshold('/sys/class/power_supply/BAT0', reader('150\n')), null)
  assert.equal(await read_charge_threshold('/sys/class/power_supply/BAT0', reader(null)), null)
  assert.equal(await read_charge_threshold('', reader('80\n')), null)
  const profile_reader = async (path) =>
    path.endsWith('platform_profile') ? 'balanced' : 'low-power balanced performance'
  assert.deepEqual(
    await read_platform_profile(profile_reader),
    { current: 'balanced', choices: ['low-power', 'balanced', 'performance'], writable: true },
  )
  assert.equal((await read_platform_profile(profile_reader, { writable: false })).writable, false)
})

test('read_platform_profile returns null when both files are missing', async () => {
  assert.equal(await read_platform_profile(async () => null), null)
})
