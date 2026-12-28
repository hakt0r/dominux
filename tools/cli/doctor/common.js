import { env, readFile } from 'rt:io'
import { find_native, find_native_in, root_of_share, SOURCE_SHARE, stat_of } from '../layout.js'
import { run as spawn, run_text } from '../exec.js'
import { attempt, the_null } from '../../../src/async.js'
export const AUDIO_LIB = 'libdominux-audio.so.1'
export const BT_LIB = 'libdominux-bt.so.1'
export const ICON_LIB = 'libdominux-icon.so.1'
export const AUDIO_DEVICE = '/dev/snd'
export const MESH_WEAK_TOKEN_BYTES = 8
export const INPUT_ACCESS_HINT =
  'run `sudo usermod -aG input $USER` then log out and back in; a logind seat session grants the /dev/input ACL automatically'
export const row = (name, ok, detail, hint = null) => ({ name, ok: Boolean(ok), detail, hint })
export const text_of = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)
export const command = (argv, options = {}) =>
  spawn(argv, { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' }, ...options })
export const exists = async (path) => !(await stat_of(path) instanceof Error)
export const read_text = (path) => readFile(path, { encoding: 'utf8' }).catch(the_null)
export const can = async (flag, path) => {
  const result = await spawn(['test', flag, path])
  return result !== null && !(result instanceof Error) && result.success === true
}
export const env_reader = (source) => (key) =>
  source === null || source === undefined ? env(key) : typeof source === 'function' ? source(key) : source[key]
export const list_names = (entries, pattern = null) =>
  (entries instanceof Error ? [] : entries)
    .map((entry) => (typeof entry === 'string' ? entry : entry.name))
    .filter((name) => pattern === null || pattern.test(name))
export const user_groups = async () => (await run_text(['id', '-nG']))?.trim().split(/\s+/) ?? []
export const read_json_file = async (path) => {
  const text = await read_text(path)
  if (text === null) return { ok: true, missing: true, value: null }
  const value = await attempt(() => JSON.parse(text))
  return value instanceof Error
    ? { ok: false, error: value.message, missing: false, value: null }
    : { ok: true, missing: false, value }
}
export const system_bus_present = async (given = null) => {
  if (typeof given === 'boolean') return given
  const address = typeof given === 'string'
    ? given
    : env('DBUS_SYSTEM_BUS_ADDRESS') ?? 'unix:path=/run/dbus/system_bus_socket'
  const match = /(?:^|;)unix:path=([^;,]+)/.exec(address)
  return exists(match?.[1] ?? '/run/dbus/system_bus_socket')
}
export const socket_state = async (path, options) => {
  if (typeof options.socket_probe === 'function') {
    const value = await attempt(() => options.socket_probe(path))
    return typeof value === 'string' ? value : value === true ? 'live' : 'absent'
  }
  if (await can('-S', path)) return 'live'
  return await can('-e', path) ? 'conflict' : 'absent'
}
export const native_present = async (dir, name, fallback = null) => {
  if (typeof fallback === 'boolean') return fallback
  if (dir !== null && dir !== undefined) return (await find_native_in(dir, name)) !== null
  return (await find_native(name)) !== null
}
export const native_root_of = async ({ dir = null, share = SOURCE_SHARE } = {}) => {
  if (dir !== null && dir !== undefined) return dir
  for (const candidate of [`${root_of_share(share)}/native`, `${share}/native`]) {
    if (await exists(candidate)) return candidate
  }
  return `${share}/native`
}
export const is_dev_checkout = (share) => !/\/share\/dominux\/?$/.test(String(share ?? ''))
export const first_text = async (paths) => {
  for (const path of paths) {
    const text = await read_text(path)
    if (text !== null) return { path, text }
  }
  return null
}
