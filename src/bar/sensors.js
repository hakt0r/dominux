import { env, readDir, readFile } from 'rt:io'
import { as_empty, as_empty_array, the_null } from '../async.js'
const CPU_FIELDS = 8, IDLE_FIELDS = new Set([3, 4]), MEGABIT = 1_000_000
const HOSTNAME_PATH = '/proc/sys/kernel/hostname', STAT_PATH = '/proc/stat', MEM_PATH = '/proc/meminfo'
const NET_PATH = '/proc/net/dev'
const THERMAL_PATH = '/sys/class/thermal/thermal_zone0/temp'
const CACHE_MS = 1000
const POWER_PATH = '/sys/class/power_supply'
const as_text = (value) => (typeof value === 'string' ? value : '')
const as_list = (value) => (Array.isArray(value) ? value : [])
const as_ratio = (numerator, denominator) => (denominator > 0 ? numerator / denominator : 0)
const numbers = (text) => String(text).trim().split(/\s+/).slice(1).map(Number)
export const cpu_sample = (text) => {
  const fields = numbers(String(text).split('\n')[0])
  let total = 0, idle = 0
  for (let index = 0; index < CPU_FIELDS; index++) {
    const value = Number.isFinite(fields[index]) ? fields[index] : 0
    total += value
    if (IDLE_FIELDS.has(index)) idle += value
  }
  return { total, idle }
}
export const core_samples = (text) => String(text).split('\n').filter((line) => /^cpu\d+\s/.test(line)).map(cpu_sample)
export const cpu_usage = (current, previous) => {
  if (previous === null) return 0
  const total = current.total - previous.total, idle = current.idle - previous.idle
  return total > 0 ? 1 - idle / total : 0
}
export const memory_sample = (text) => {
  const fields = Object.fromEntries(
    String(text).split('\n').map((line) => line.split(':')).filter(([key]) => key !== undefined && key.length > 0).map((
      [key, value],
    ) => [key.trim(), Number.parseInt(value, 10) || 0]),
  )
  return { total: fields.MemTotal ?? 0, available: fields.MemAvailable ?? 0 }
}
export const memory_used = ({ total, available }) => 1 - as_ratio(available, total)
export const network_sample = (text) => {
  let rx = 0, tx = 0
  for (const line of String(text).split('\n')) {
    const colon = line.indexOf(':')
    if (colon < 0) continue
    const fields = line.slice(colon + 1).trim().split(/\s+/)
    rx += Number(fields[0]) || 0
    tx += Number(fields[8]) || 0
  }
  return { rx, tx }
}
export const network_rate = (current, previous, seconds) =>
  previous === null || seconds <= 0
    ? { rx: 0, tx: 0 }
    : { rx: Math.max(0, (current.rx - previous.rx) / seconds), tx: Math.max(0, (current.tx - previous.tx) / seconds) }
export const temperature_c = (text) => {
  const milli = Number.parseFloat(text)
  return Number.isFinite(milli) ? milli / 1000 : null
}
export const rate_level = (rate) => Math.min(1, (rate.rx + rate.tx) / MEGABIT)
const read_text = (read_file, path) =>
  Promise.resolve().then(() => read_file(path, { encoding: 'utf8' })).then(as_text, as_empty)
const read_number = (read_file, path) =>
  read_text(read_file, path).then((text) => {
    const value = Number.parseFloat(text)
    return Number.isFinite(value) ? value : null
  })
const battery_state = async (read_file, read_dir) => {
  for (const entry of await Promise.resolve().then(() => read_dir(POWER_PATH)).then(as_list, as_empty_array)) {
    const name = typeof entry === 'string' ? entry : entry?.name
    if (typeof name !== 'string') continue
    const capacity = await read_number(read_file, `${POWER_PATH}/${name}/capacity`)
    if (capacity === null) continue
    const status = await read_text(read_file, `${POWER_PATH}/${name}/status`)
    return { level: capacity / 100, charging: status.trim().toLowerCase() === 'charging' }
  }
  return null
}
const identity = async (read_file, env_of) => {
  const host = await read_text(read_file, HOSTNAME_PATH),
    user = await Promise.resolve().then(() => env_of('USER')).catch(the_null)
  return { user: String(user ?? '').trim() || 'user', host: host.trim() || 'dominux' }
}
export const create_sensors = (
  { read_file = readFile, read_dir = readDir, env_of = env, clock = () => Date.now() } = {},
) => {
  let previous = null, who_cache = null
  let battery_cache = { at: -Infinity, value: null }
  let temperature_cache = { at: -Infinity, value: null }
  const read = async () => {
    const at = clock(), battery_due = at - battery_cache.at >= CACHE_MS,
      thermal_due = at - temperature_cache.at >= CACHE_MS
    const [cpu_text, mem_text, net_text, temp_text, battery, who] = await Promise.all([
      read_text(read_file, STAT_PATH),
      read_text(read_file, MEM_PATH),
      read_text(read_file, NET_PATH),
      thermal_due ? read_text(read_file, THERMAL_PATH) : Promise.resolve(null),
      battery_due ? battery_state(read_file, read_dir) : Promise.resolve(battery_cache.value),
      who_cache === null ? identity(read_file, env_of) : Promise.resolve(who_cache),
    ])
    const temperature = thermal_due ? temperature_c(temp_text) : temperature_cache.value
    if (thermal_due) temperature_cache = { at, value: temperature }
    if (battery_due) battery_cache = { at, value: battery }
    if (who_cache === null) who_cache = who
    const cpu = cpu_sample(cpu_text), cores = core_samples(cpu_text), net = network_sample(net_text)
    const usage = previous === null ? 0 : cpu_usage(cpu, previous.cpu)
    const rate = previous === null ? { rx: 0, tx: 0 } : network_rate(net, previous.net, (at - previous.at) / 1000)
    const coreUsage = previous === null || previous.cores.length !== cores.length
      ? cores.map(() => 0)
      : cores.map((sample, index) => cpu_usage(sample, previous.cores[index]))
    previous = { at, cpu, cores, net }
    return {
      ...who,
      cpu: usage,
      cores: coreUsage,
      memory: memory_used(memory_sample(mem_text)),
      net: rate_level(rate),
      rx: rate.rx,
      tx: rate.tx,
      temperature,
      battery,
    }
  }
  return { read }
}
