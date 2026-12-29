import { readDir, readFile, stat, writeFile } from 'rt:io'
import { the_error } from '../../async.js'
export const PLATFORM_PROFILE_PATH = '/sys/firmware/acpi/platform_profile'
const PLATFORM_PROFILE_CHOICES_PATH = '/sys/firmware/acpi/platform_profile_choices'
const CHARGE_THRESHOLD_FILE = 'charge_control_end_threshold'
export const CPUFREQ_PATH = '/sys/devices/system/cpu/cpufreq'
const SCALING_GOVERNOR_FILE = 'scaling_governor'
const SCALING_AVAILABLE_GOVERNORS_FILE = 'scaling_available_governors'
const FULL_PERCENT = 100
const POLICY_NAME = /^policy(\d+)$/
const PROFILE_NAME = /^[a-z0-9-]+$/
const GOVERNOR_NAME = /^[a-z0-9_-]+$/
const WRITE_BITS = Object.freeze({ owner: 0o200, group: 0o020, other: 0o002 })
const as_text = (value) => (typeof value === 'string' ? value.trim() : null)
const read_text = (path) => readFile(path, { encoding: 'utf8' }).then(as_text, () => null)
const write_text = (path, text) =>
  writeFile(path, `${text}\n`).then(() => null, (error) => (error instanceof Error ? error : new Error(String(error))))
const words = (text) => String(text ?? '').split(/\s+/).filter((word) => word !== '')
const entry_name = (entry) => (typeof entry === 'string' ? entry : String(entry?.name ?? ''))
const names_of = (entries) =>
  Array.isArray(entries) ? entries.map(entry_name).filter((name) => name !== '') : []
const read_entries = (path) => Promise.resolve().then(() => readDir(path)).catch(() => [])
const ids_of = async () => {
  const status = await readFile('/proc/self/status', { encoding: 'utf8' }).catch(() => '')
  const uid = /^Uid:\s+(\d+)/m.exec(String(status ?? ''))
  const gid = /^Gid:\s+(\d+)/m.exec(String(status ?? ''))
  return { uid: uid === null ? null : Number(uid[1]), gid: gid === null ? null : Number(gid[1]) }
}
const mode_allows = (info, ids) => {
  if (info === null || typeof info !== 'object') return true
  const mode = Number(info.mode ?? 0)
  if (!Number.isFinite(mode) || mode === 0) return true
  if (ids.uid === 0) return true
  if (ids.uid !== null && Number(info.uid) === ids.uid) return (mode & WRITE_BITS.owner) !== 0
  if (ids.gid !== null && Number(info.gid) === ids.gid) return (mode & WRITE_BITS.group) !== 0
  return (mode & WRITE_BITS.other) !== 0
}
const write_access = async (path, options = {}) => {
  if (typeof options.writable === 'boolean') return options.writable
  const probe = typeof options.stat === 'function' ? options.stat : stat
  const ids = typeof options.uid === 'number'
    ? { uid: options.uid, gid: typeof options.gid === 'number' ? options.gid : null }
    : await ids_of()
  const info = await Promise.resolve().then(() => probe(path)).catch(() => null)
  return mode_allows(info, ids)
}
const policy_sort = (left, right) => Number(POLICY_NAME.exec(left)[1]) - Number(POLICY_NAME.exec(right)[1])
const unique = (values) => [...new Set(values.filter((value) => value !== ''))]
export const read_platform_profile = async (read = read_text, options = {}) => {
  const current = await read(PLATFORM_PROFILE_PATH)
  const choices = await read(PLATFORM_PROFILE_CHOICES_PATH)
  if (current === null && choices === null) return null
  const writable = typeof options.writable === 'boolean'
    ? options.writable
    : read === read_text ? await write_access(PLATFORM_PROFILE_PATH, options) : true
  return { current: current ?? '', choices: words(choices), writable }
}
export const write_platform_profile = async (profile, write = write_text) => {
  if (typeof profile !== 'string' || !PROFILE_NAME.test(profile)) {
    return new Error(`invalid platform profile: ${profile}`)
  }
  const outcome = await Promise.resolve().then(() => write(PLATFORM_PROFILE_PATH, profile)).catch(the_error)
  return outcome instanceof Error ? outcome : null
}
const policy_names = (entries) =>
  entries.filter((name) => POLICY_NAME.test(name)).sort(policy_sort)
const policy_row = async (name, read) => {
  const base = `${CPUFREQ_PATH}/${name}`
  const current = as_text(await read(`${base}/${SCALING_GOVERNOR_FILE}`))
  if (current === null || current === '') return null
  const available = words(await read(`${base}/${SCALING_AVAILABLE_GOVERNORS_FILE}`))
  return { policy: name, current, available }
}
export const read_cpufreq = async (options = {}) => {
  const read = typeof options.read === 'function' ? options.read : read_text
  const list = typeof options.read_dir === 'function' ? options.read_dir : read_entries
  const names = policy_names(names_of(await list(CPUFREQ_PATH)))
  if (names.length === 0) return null
  const rows = (await Promise.all(names.map((name) => policy_row(name, read)))).filter((row) => row !== null)
  if (rows.length === 0) return null
  const available = unique(rows.flatMap((row) => row.available))
  const currents = unique(rows.map((row) => row.current))
  const active = currents.length === 1 ? currents[0] : ''
  const writable = typeof options.writable === 'boolean'
    ? options.writable
    : read === read_text && list === read_entries
    ? await write_access(`${CPUFREQ_PATH}/${rows[0].policy}/${SCALING_GOVERNOR_FILE}`, options)
    : true
  return {
    policies: rows.map((row) => ({ policy: row.policy, current: row.current })),
    available: available.length > 0 ? available : currents,
    active,
    writable,
  }
}
export const write_governor = async (governor, options = {}) => {
  if (typeof governor !== 'string' || !GOVERNOR_NAME.test(governor)) {
    return new Error(`invalid governor: ${governor}`)
  }
  const list = typeof options.read_dir === 'function' ? options.read_dir : read_entries
  const names = Array.isArray(options.policies)
    ? policy_names(options.policies)
    : policy_names(names_of(await list(CPUFREQ_PATH)))
  if (names.length === 0) return new Error('cpufreq is unavailable')
  const write = typeof options.write === 'function' ? options.write : write_text
  const results = await Promise.all(
    names.map((name) =>
      Promise.resolve().then(() => write(`${CPUFREQ_PATH}/${name}/${SCALING_GOVERNOR_FILE}`, governor)).catch(the_error)
    ),
  )
  return results.find((result) => result instanceof Error) ?? null
}
export const read_charge_threshold = async (native_path, read = read_text) => {
  if (typeof native_path !== 'string' || native_path === '') return null
  const text = await read(`${native_path}/${CHARGE_THRESHOLD_FILE}`)
  if (text === null) return null
  const value = Number.parseFloat(text)
  return Number.isFinite(value) && value >= 0 && value <= FULL_PERCENT ? value : null
}
