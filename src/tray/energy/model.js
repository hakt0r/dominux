import { duration_text } from './format.js'
const DEVICE_STATE = Object.freeze({ 1: 'charging', 2: 'discharging', 3: 'empty', 4: 'full', 5: 'pending-charge', 6: 'pending-discharge' })
const BATTERY_TYPE = 2; export const CHARGING_STATES = Object.freeze(['charging', 'pending-charge'])
const DISCHARGING_STATES = Object.freeze(['discharging', 'pending-discharge']); const LOW_PERCENT = 15
const WARN_PERCENT = 40; const WARNING_WARN = 3; const WARNING_BAD = 4; const the_number = (value) => {
  const parsed = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  return Number.isFinite(parsed) ? parsed : null}
const the_text = (value) => (typeof value === 'string' ? value.trim() : '')
// UPower reports 0 for properties a device does not carry, and 0 seconds means unknown.
const positive = (value) => (the_number(value) ?? 0) > 0 ? the_number(value) : null
const non_zero = (value) => { const parsed = the_number(value); return parsed === null || parsed === 0 ? null : parsed }
const unwrap = (value) => (value !== null && typeof value === 'object' && 'value' in value ? value.value : value)
export const prop_value = (props, name) => { if (props instanceof Map) return unwrap(props.get(name))
  return props !== null && typeof props === 'object' ? unwrap(props[name]) : undefined}
export const state_name = (state) => DEVICE_STATE[Number(state)] ?? 'unknown'
export const state_label = (state) => String(state ?? '').replace(/-/g, ' ')
export const device_of = (path, props = {}) => { const read = (name) => prop_value(props, name); return {
    path, type: the_number(read('Type')) ?? 0, state: the_number(read('State')) ?? 0,
    percentage: the_number(read('Percentage')), energy: the_number(read('Energy')),
    energy_full: positive(read('EnergyFull')), energy_full_design: positive(read('EnergyFullDesign')),
    energy_rate: the_number(read('EnergyRate')), voltage: positive(read('Voltage')),
    time_to_empty: non_zero(read('TimeToEmpty')), time_to_full: non_zero(read('TimeToFull')),
    capacity: positive(read('Capacity')), cycles: the_number(read('CycleCount')),
    health: positive(read('HealthPercentage')), warning_level: the_number(read('WarningLevel')) ?? 0,
    present: read('IsPresent') !== false, rechargeable: read('IsRechargeable') !== false,
    icon: the_text(read('IconName')), model: the_text(read('Model')), native_path: the_text(read('NativePath')),
    temperature: non_zero(read('Temperature')), threshold: positive(read('ChargeControlEndThreshold')),}}
const is_battery = (device) => device.type === BATTERY_TYPE && device.present !== false
const known = (values) => values.filter((value) => value !== null && value !== undefined)
const sum_known = (values) => { const list = known(values); return list.length === 0 ? null : list.reduce((total, value) => total + value, 0) }
const sum_all = (values) => values.length === 0 || known(values).length !== values.length ? null : sum_known(values)
const first_known = (values) => values.find((value) => value !== null && value !== undefined) ?? null
const max_known = (values) => { const list = known(values); return list.length === 0 ? null : Math.max(...list) }
const pick = (source, name, fallback) => source !== null && source[name] !== null && source[name] !== undefined ? source[name] : fallback
const weight_of = (battery) => battery.energy_full ?? battery.percentage ?? 0
const weighted_percent = (batteries) => { const list = batteries.filter((battery) => battery.percentage !== null)
  if (list.length === 0) return null; const total = list.reduce((sum, battery) => sum + weight_of(battery), 0)
  return total <= 0 ? Math.round(sum_known(list.map((battery) => battery.percentage)) / list.length)
    : Math.round(list.reduce((sum, battery) => sum + battery.percentage * weight_of(battery), 0) / total)}
const combined_state = (batteries, percent) => { const names = batteries.map((battery) => state_name(battery.state))
  if (names.some((name) => CHARGING_STATES.includes(name))) return 'charging'
  if (names.some((name) => DISCHARGING_STATES.includes(name))) return 'discharging'
  if (percent !== null && percent >= 100) return 'full'; if (percent !== null && percent <= 0) return 'empty'
  return names[0] ?? 'unknown'}; const capacity_of = (source, batteries) => {
  const direct = pick(source, 'capacity', null); if (direct !== null) return direct
  const full = sum_all(batteries.map((battery) => battery.energy_full))
  const design = sum_all(batteries.map((battery) => battery.energy_full_design))
  return full !== null && design !== null && design > 0 ? (full / design) * 100 : null}
const batteries_of = (devices, display) => {
  const unique = devices.filter(is_battery).filter((device, index, all) => all.findIndex((entry) => entry.path === device.path) === index)
  const detached = unique.filter((device) => display === null || device.path !== display.path)
  return detached.length > 0 ? detached : unique}; export const summarize = (devices = [], display = null) => {
  const batteries = batteries_of(devices, display); if (batteries.length === 0 && display === null) return null
  const percent = pick(display, 'percentage', weighted_percent(batteries))
  const state = display !== null && display.state !== 0 ? state_name(display.state) : combined_state(batteries, percent)
  const rate = pick(display, 'energy_rate', first_known(batteries.map((b) => b.energy_rate)))
  const voltage = pick(display, 'voltage', first_known(batteries.map((b) => b.voltage)))
  const capacity = capacity_of(display, batteries)
  const warning = max_known([display === null ? null : display.warning_level, ...batteries.map((b) => b.warning_level)])
  const primary = batteries[0] ?? null; return { count: batteries.length, percent, state,
    rate, rate_w: rate === null ? null : Math.abs(rate),
    current: rate !== null && voltage !== null && voltage > 0 ? Math.abs(rate) / voltage : null,
    voltage, time_to_empty: pick(display, 'time_to_empty', null), time_to_full: pick(display, 'time_to_full', null),
    energy: pick(display, 'energy', sum_all(batteries.map((b) => b.energy))),
    energy_full: pick(display, 'energy_full', sum_all(batteries.map((b) => b.energy_full))),
    energy_full_design: pick(display, 'energy_full_design', sum_all(batteries.map((b) => b.energy_full_design))),
    capacity, wear: capacity === null ? null : Math.max(0, 100 - capacity),
    health: pick(display, 'health', capacity), cycles: sum_known(batteries.map((b) => b.cycles)),
    temperature: pick(display, 'temperature', first_known(batteries.map((b) => b.temperature))),
    threshold: pick(display, 'threshold', first_known(batteries.map((b) => b.threshold))),
    warning_level: warning ?? 0, model: pick(display, 'model', primary?.model ?? ''),
    native_path: pick(display, 'native_path', primary?.native_path ?? ''),
    present: display !== null ? display.present : batteries.some((battery) => battery.present),
    icon: pick(display, 'icon', primary?.icon ?? ''),
    rechargeable: pick(display, 'rechargeable', primary?.rechargeable ?? false),}}
export const battery_tone = (battery) => { if (battery === null || battery.percent === null) return 'dim'
  if (CHARGING_STATES.includes(battery.state)) return 'good'; if (battery.warning_level >= WARNING_BAD) return 'bad'
  if (battery.warning_level >= WARNING_WARN) return 'warn'; if (battery.percent <= LOW_PERCENT) return 'bad'
  return battery.percent <= WARN_PERCENT ? 'warn' : 'good'}; export const time_text = (battery) => {
  if (battery === null) return ''
  if (DISCHARGING_STATES.includes(battery.state) && battery.time_to_empty > 0) return `${duration_text(battery.time_to_empty)} left`
  if (CHARGING_STATES.includes(battery.state) && battery.time_to_full > 0) return `full in ${duration_text(battery.time_to_full)}`
  return ''}; export const external_power = (battery, on_battery) => {
  if (typeof on_battery === 'boolean') return !on_battery; if (battery === null) return null
  if (CHARGING_STATES.includes(battery.state)) return true
  return DISCHARGING_STATES.includes(battery.state) ? false : null}
