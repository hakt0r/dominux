import { duration_text } from './format.js'

export const DEVICE_STATE = Object.freeze({
  1: 'charging',
  2: 'discharging',
  3: 'empty',
  4: 'full',
  5: 'pending-charge',
  6: 'pending-discharge',
})

export const BATTERY_TYPE = 2
export const CHARGING_STATES = Object.freeze(['charging', 'pending-charge'])
export const DISCHARGING_STATES = Object.freeze(['discharging', 'pending-discharge'])
export const LOW_PERCENT = 15
export const WARN_PERCENT = 40
export const WARNING_WARN = 3
export const WARNING_BAD = 4

const the_number = (value) => {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : null
}

const the_text = (value) => (typeof value === 'string' ? value.trim() : '')

// UPower reports 0 for properties a device does not carry, and defines 0
// seconds as "unknown". Treating those as real values showed a healthy battery
// as 0 % capacity and 100 % wear.
const positive = (value) => {
  const parsed = the_number(value)
  return parsed !== null && parsed > 0 ? parsed : null
}

const non_zero = (value) => {
  const parsed = the_number(value)
  return parsed === null || parsed === 0 ? null : parsed
}

const unwrap = (value) => (value !== null && typeof value === 'object' && 'value' in value ? value.value : value)

export const prop_value = (props, name) => {
  if (props instanceof Map) return unwrap(props.get(name))
  if (props !== null && typeof props === 'object') return unwrap(props[name])
  return undefined
}

export const state_name = (state) => DEVICE_STATE[Number(state)] ?? 'unknown'

export const state_label = (state) => String(state ?? '').replace(/-/g, ' ')

export const device_of = (path, props = {}) => {
  const read = (name) => prop_value(props, name)
  return {
    path,
    type: the_number(read('Type')) ?? 0,
    state: the_number(read('State')) ?? 0,
    percentage: the_number(read('Percentage')),
    energy: the_number(read('Energy')),
    energy_full: positive(read('EnergyFull')),
    energy_full_design: positive(read('EnergyFullDesign')),
    energy_rate: the_number(read('EnergyRate')),
    voltage: positive(read('Voltage')),
    time_to_empty: non_zero(read('TimeToEmpty')),
    time_to_full: non_zero(read('TimeToFull')),
    capacity: positive(read('Capacity')),
    cycles: the_number(read('CycleCount')),
    health: positive(read('HealthPercentage')),
    warning_level: the_number(read('WarningLevel')) ?? 0,
    present: read('IsPresent') !== false,
    rechargeable: read('IsRechargeable') !== false,
    icon: the_text(read('IconName')),
    model: the_text(read('Model')),
    native_path: the_text(read('NativePath')),
    temperature: non_zero(read('Temperature')),
    threshold: positive(read('ChargeControlEndThreshold')),
  }
}

export const is_battery = (device) => device.type === BATTERY_TYPE && device.present !== false

const sum_known = (values) => {
  const known = values.filter((value) => value !== null && value !== undefined)
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0)
}

const sum_all = (values) => {
  if (values.length === 0) return null
  return values.every((value) => value !== null && value !== undefined) ? sum_known(values) : null
}

const first_known = (values) => values.find((value) => value !== null && value !== undefined) ?? null

const max_known = (values) => {
  const known = values.filter((value) => value !== null && value !== undefined)
  return known.length === 0 ? null : Math.max(...known)
}

const pick = (source, name, fallback) =>
  source !== null && source[name] !== null && source[name] !== undefined ? source[name] : fallback

const weight_of = (battery) => battery.energy_full ?? battery.percentage ?? 0

const weighted_percent = (batteries) => {
  const known = batteries.filter((battery) => battery.percentage !== null)
  if (known.length === 0) return null
  const total = known.reduce((sum, battery) => sum + weight_of(battery), 0)
  if (total <= 0) return Math.round(sum_known(known.map((battery) => battery.percentage)) / known.length)
  const weighted = known.reduce((sum, battery) => sum + battery.percentage * weight_of(battery), 0)
  return Math.round(weighted / total)
}

const combined_state = (batteries, percent) => {
  const names = batteries.map((battery) => state_name(battery.state))
  if (names.some((name) => name === 'charging' || name === 'pending-charge')) return 'charging'
  if (names.some((name) => name === 'discharging' || name === 'pending-discharge')) return 'discharging'
  if (percent !== null && percent >= 100) return 'full'
  if (percent !== null && percent <= 0) return 'empty'
  return names[0] ?? 'unknown'
}

const capacity_of = (source, batteries) => {
  const direct = pick(source, 'capacity', null)
  if (direct !== null) return direct
  const full = sum_all(batteries.map((battery) => battery.energy_full))
  const design = sum_all(batteries.map((battery) => battery.energy_full_design))
  return full !== null && design !== null && design > 0 ? (full / design) * 100 : null
}

const batteries_of = (devices, display) => {
  const present = devices
    .filter(is_battery)
    .filter((device, index, all) => all.findIndex((entry) => entry.path === device.path) === index)
  const detached = present.filter((device) => display === null || device.path !== display.path)
  return detached.length > 0 ? detached : present
}

const identity_of = (display, batteries) => {
  const percent = pick(display, 'percentage', weighted_percent(batteries))
  const state = display !== null && display.state !== 0 ? state_name(display.state) : combined_state(batteries, percent)
  return { count: batteries.length, percent, state }
}

const flows_of = (display, batteries) => {
  const rate = pick(display, 'energy_rate', first_known(batteries.map((battery) => battery.energy_rate)))
  const voltage = pick(display, 'voltage', first_known(batteries.map((battery) => battery.voltage)))
  return {
    rate,
    rate_w: rate === null ? null : Math.abs(rate),
    current: rate !== null && voltage !== null && voltage > 0 ? Math.abs(rate) / voltage : null,
    voltage,
    time_to_empty: pick(display, 'time_to_empty', null),
    time_to_full: pick(display, 'time_to_full', null),
  }
}

const health_of = (display, batteries) => {
  const full = pick(display, 'energy_full', sum_all(batteries.map((battery) => battery.energy_full)))
  const design = pick(display, 'energy_full_design', sum_all(batteries.map((battery) => battery.energy_full_design)))
  const capacity = capacity_of(display, batteries)
  const warnings = batteries.map((battery) => battery.warning_level)
  const warning = max_known([display === null ? null : display.warning_level, ...warnings])
  return {
    energy: pick(display, 'energy', sum_all(batteries.map((battery) => battery.energy))),
    energy_full: full,
    energy_full_design: design,
    capacity,
    wear: capacity === null ? null : Math.max(0, 100 - capacity),
    health: pick(display, 'health', capacity),
    cycles: sum_known(batteries.map((battery) => battery.cycles)),
    temperature: pick(display, 'temperature', first_known(batteries.map((battery) => battery.temperature))),
    threshold: pick(display, 'threshold', first_known(batteries.map((battery) => battery.threshold))),
    warning_level: warning ?? 0,
  }
}

const detail_of = (display, batteries) => {
  const primary = batteries[0] ?? null
  return {
    model: pick(display, 'model', primary?.model ?? ''),
    native_path: pick(display, 'native_path', primary?.native_path ?? ''),
    present: display !== null ? display.present : batteries.some((battery) => battery.present),
    icon: pick(display, 'icon', primary?.icon ?? ''),
    rechargeable: pick(display, 'rechargeable', primary?.rechargeable ?? false),
  }
}

export const summarize = (devices = [], display = null) => {
  const batteries = batteries_of(devices, display)
  if (batteries.length === 0 && display === null) return null
  return {
    ...identity_of(display, batteries),
    ...flows_of(display, batteries),
    ...health_of(display, batteries),
    ...detail_of(display, batteries),
  }
}

export const battery_tone = (battery) => {
  if (battery === null || battery.percent === null) return 'dim'
  if (CHARGING_STATES.includes(battery.state)) return 'good'
  if (battery.warning_level >= WARNING_BAD) return 'bad'
  if (battery.warning_level >= WARNING_WARN) return 'warn'
  if (battery.percent <= LOW_PERCENT) return 'bad'
  if (battery.percent <= WARN_PERCENT) return 'warn'
  return 'good'
}

export const time_text = (battery) => {
  if (battery === null) return ''
  if (DISCHARGING_STATES.includes(battery.state) && battery.time_to_empty > 0) {
    return `${duration_text(battery.time_to_empty)} left`
  }
  if (CHARGING_STATES.includes(battery.state) && battery.time_to_full > 0) {
    return `full in ${duration_text(battery.time_to_full)}`
  }
  return ''
}

export const external_power = (battery, on_battery) => {
  if (typeof on_battery === 'boolean') return !on_battery
  if (battery === null) return null
  if (CHARGING_STATES.includes(battery.state)) return true
  if (DISCHARGING_STATES.includes(battery.state)) return false
  return null
}
