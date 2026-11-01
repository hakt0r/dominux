const POWER_SUPPLY_SHAPE = /^\/sys\/class\/power_supply\/([^/]+)\/([a-z_]+)$/
const BATTERY_PREFIX = 'BAT'
const WATT_SCALE = 1_000_000
const MILLI_SCALE = 1000
const SECOND_SCALE = 3600
const MINUTE_SCALE = 60
const FULL_PERCENT = 100
const LOW_PERCENT = 15
const WARN_PERCENT = 40

const number_of = (text) => {
  const parsed = Number.parseFloat(String(text ?? '').trim())
  return Number.isFinite(parsed) ? parsed : null
}

const word_of = (text) => String(text ?? '').trim().toLowerCase()
const words_of = (text) => word_of(text).split(/\s+/).filter((word) => word !== '')
const scaled = (value, scale) => (value === null ? null : value / scale)
const seconds_of = (hours) => (hours === null ? null : Math.round(hours * SECOND_SCALE))
const sum_known = (values) => {
  const known = values.filter((value) => value !== null && value !== undefined)
  return known.length === 0 ? null : known.reduce((total, value) => total + value, 0)
}
const sum_all = (values) => (values.every((value) => value !== null) ? sum_known(values) : null)
const hours_of = (amount, rate) => (amount !== null && rate > 0 ? amount / rate : null)
const recharge_hours = (capacity, amount, rate) =>
  capacity !== null && amount !== null && capacity > amount ? hours_of(capacity - amount, rate) : null

const supply_groups = (values) =>
  Object.entries(values).reduce((groups, [path, text]) => {
    const match = POWER_SUPPLY_SHAPE.exec(path)
    if (match === null) return groups
    const [, name, field] = match
    groups[name] = { ...groups[name], [field]: text }
    return groups
  }, {})

const battery_of = (fields) => {
  const percent = number_of(fields.capacity)
  const energy_now = number_of(fields.energy_now)
  const energy_full = number_of(fields.energy_full)
  const charge_now = number_of(fields.charge_now)
  const charge_full = number_of(fields.charge_full)
  if (percent === null && energy_now === null && charge_now === null) return null
  return {
    percent,
    status: word_of(fields.status) || 'unknown',
    power: Math.abs(number_of(fields.power_now) ?? number_of(fields.current_now) ?? 0),
    energy_now,
    energy_full,
    charge_now,
    charge_full,
    weight: energy_full ?? charge_full ?? percent ?? 0,
    cycles: number_of(fields.cycle_count),
  }
}

const batteries_of = (groups) =>
  Object.entries(groups)
    .filter(([name]) => name.startsWith(BATTERY_PREFIX))
    .map(([, fields]) => battery_of(fields))
    .filter((battery) => battery !== null)

const percent_of = (batteries) => {
  if (batteries.every((battery) => battery.percent !== null && battery.weight > 0)) {
    const total = batteries.reduce((sum, battery) => sum + battery.weight, 0)
    const weighted = batteries.reduce((sum, battery) => sum + battery.percent * battery.weight, 0)
    return Math.round(weighted / total)
  }
  const percents = batteries.map((battery) => battery.percent).filter((percent) => percent !== null)
  return percents.length === 0 ? null : Math.round(sum_known(percents) / percents.length)
}

const status_of = (batteries, percent) => {
  const statuses = batteries.map((battery) => battery.status)
  if (statuses.includes('charging')) return 'charging'
  if (statuses.includes('discharging')) return 'discharging'
  if (percent !== null && percent >= FULL_PERCENT) return 'full'
  return statuses[0]
}

const battery_state = (batteries) => {
  if (batteries.length === 0) return null
  const percent = percent_of(batteries)
  const status = status_of(batteries, percent)
  const energy_now = sum_all(batteries.map((battery) => battery.energy_now))
  const energy_full = sum_all(batteries.map((battery) => battery.energy_full))
  const charge_now = sum_all(batteries.map((battery) => battery.charge_now))
  const charge_full = sum_all(batteries.map((battery) => battery.charge_full))
  const power = batteries.reduce((total, battery) => total + battery.power, 0)
  const remaining = energy_now ?? charge_now
  const capacity = energy_full ?? charge_full
  const charging = status === 'charging'
  return {
    count: batteries.length,
    percent,
    status,
    charging,
    discharging: status === 'discharging',
    eta_seconds: seconds_of(charging ? null : hours_of(remaining, power)),
    full_seconds: seconds_of(charging ? recharge_hours(capacity, remaining, power) : null),
    energy_wh: scaled(energy_now, WATT_SCALE),
    energy_full_wh: scaled(energy_full, WATT_SCALE),
    charge_mah: scaled(charge_now, MILLI_SCALE),
    power_w: power > 0 ? power / WATT_SCALE : null,
    cycles: sum_known(batteries.map((battery) => battery.cycles)),
  }
}

const ac_state = (groups) => {
  const supply = Object.entries(groups).find(([name, fields]) => !name.startsWith(BATTERY_PREFIX) && 'online' in fields)
  return supply === undefined ? null : { name: supply[0], online: number_of(supply[1].online) === 1 }
}

export const parse_power = (values = {}) => {
  const groups = supply_groups(values)
  return { battery: battery_state(batteries_of(groups)), ac: ac_state(groups) }
}

export const governor_of = (current, available) => {
  const name = word_of(current)
  return name === '' ? null : { current: name, available: words_of(available) }
}

export const profile_of = (current, choices) => {
  const name = word_of(current)
  return name === '' ? null : { current: name, choices: words_of(choices) }
}

export const temperature_c = (text) => scaled(number_of(text), MILLI_SCALE)

const duration_text = (seconds) => {
  if (seconds === null) return ''
  const minutes = Math.max(1, Math.round(seconds / MINUTE_SCALE))
  const hours = Math.floor(minutes / MINUTE_SCALE)
  const rest = minutes % MINUTE_SCALE
  if (hours === 0) return `${rest}m`
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

export const eta_text = (battery) => {
  if (battery === null) return ''
  if (battery.charging && battery.full_seconds !== null) return `full in ${duration_text(battery.full_seconds)}`
  if (battery.discharging && battery.eta_seconds !== null) return `${duration_text(battery.eta_seconds)} left`
  return ''
}

export const battery_tone = (battery) => {
  if (battery === null || battery.percent === null) return 'dim'
  if (battery.charging) return 'good'
  if (battery.percent <= LOW_PERCENT) return 'bad'
  if (battery.percent <= WARN_PERCENT) return 'warn'
  return 'good'
}
