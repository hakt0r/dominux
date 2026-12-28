import { readDir, readFile } from 'rt:io'

const DECODER = new TextDecoder()
const the_error = (error) => error
const noop = () => {}
const DEFAULT_DIR = '/sys/class/rfkill'

const read_text = async (path) => {
  const data = await Promise.resolve().then(() => readFile(path)).catch(the_error)
  if (data instanceof Error) return null
  const text = typeof data === 'string' ? data : DECODER.decode(data)
  return text.trim()
}

const flag = (text) => text === '1' || text === 'true'

const device_from_dir = async (dir, name) => {
  const type = await read_text(`${dir}/${name}/type`)
  if (type === null) return null
  const soft = await read_text(`${dir}/${name}/soft`)
  const hard = await read_text(`${dir}/${name}/hard`)
  return { name, type, soft: flag(soft), hard: flag(hard ?? '0') }
}

export const read_sysfs_rfkill = async (dir = DEFAULT_DIR) => {
  const entries = await Promise.resolve().then(() => readDir(dir)).catch(the_error)
  if (entries instanceof Error) return []
  const names = entries
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
    .filter((name) => typeof name === 'string' && name.startsWith('rfkill'))
  const devices = await Promise.all(names.map((name) => device_from_dir(dir, name)))
  return devices.filter((device) => device !== null)
}

const normalize_entry = (entry) => {
  if (entry === null || typeof entry !== 'object') return null
  const type = typeof entry.type === 'string' ? entry.type : 'bluetooth'
  if (type !== 'bluetooth') return null
  return {
    name: String(entry.name ?? ''),
    type,
    soft: entry.soft === true || entry.soft === 1,
    hard: entry.hard === true || entry.hard === 1,
  }
}

export const normalize_rfkill = (input) => {
  if (input === null || input === undefined) return { blocked: false, soft: false, hard: false, devices: [] }
  if (!Array.isArray(input) && typeof input === 'object' && ('blocked' in input || !('soft' in input))) {
    const devices = Array.isArray(input.devices) ? input.devices.map(normalize_entry).filter(Boolean) : []
    const soft = input.soft === true || devices.some((entry) => entry.soft)
    const hard = input.hard === true || devices.some((entry) => entry.hard)
    return { blocked: input.blocked === true || soft || hard, soft, hard, devices }
  }
  if (!Array.isArray(input)) {
    const single = normalize_entry(input)
    const devices = single === null ? [] : [single]
    const soft = devices.some((entry) => entry.soft)
    const hard = devices.some((entry) => entry.hard)
    return { blocked: soft || hard, soft, hard, devices }
  }
  const devices = input.map(normalize_entry).filter((entry) => entry !== null)
  const soft = devices.some((entry) => entry.soft)
  const hard = devices.some((entry) => entry.hard)
  return { blocked: soft || hard, soft, hard, devices }
}

const same_state = (left, right) =>
  left.blocked === right.blocked &&
  left.soft === right.soft &&
  left.hard === right.hard &&
  left.devices.length === right.devices.length &&
  left.devices.every((entry, index) => {
    const other = right.devices[index]
    return entry.name === other.name && entry.soft === other.soft && entry.hard === other.hard
  })

export const create_rfkill = ({
  read = () => read_sysfs_rfkill(),
  now = Date.now,
  interval_ms = 1000,
  on_change = noop,
} = {}) => {
  let current = { blocked: false, soft: false, hard: false, devices: [] }
  let checked_at = -Infinity

  const refresh = async () => {
    checked_at = now()
    const read_value = await Promise.resolve().then(() => read()).catch(the_error)
    if (read_value instanceof Error) return read_value
    const next = normalize_rfkill(read_value)
    if (same_state(current, next)) return next
    const previous = current
    current = next
    on_change(previous, next)
    return next
  }

  const poll = async (at = now()) => {
    if (at - checked_at < interval_ms) return null
    checked_at = at
    return refresh()
  }

  return {
    refresh,
    poll,
    state: () => current,
    blocked: () => current.blocked,
  }
}
