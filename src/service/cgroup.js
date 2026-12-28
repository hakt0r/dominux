import { env, mkdir, readFile, remove, stat, writeFile } from 'rt:io'
import { Command } from 'rt:process'
import { attempt, the_error } from '../async.js'
const decoder = new TextDecoder()
const DEFAULT_ROOT = '/sys/fs/cgroup'
const SLICES = Object.freeze({ user: 'dominux.slice', session: 'dominux.slice', system: 'dominux-system.slice' })
const LIMIT_FILES = Object.freeze({
  memoryMax: 'memory.max',
  memoryHigh: 'memory.high',
  tasksMax: 'pids.max',
  cpuWeight: 'cpu.weight',
})
const fs_of = (options = {}) => {
  const source = options.fs ?? {}
  return {
    readFile: source.readFile ?? readFile,
    writeFile: source.writeFile ?? writeFile,
    mkdir: source.mkdir ?? mkdir,
    stat: source.stat ?? stat,
    remove: source.remove ?? remove,
  }
}
const read_text = async (fs, path) => {
  const value = await attempt(() => fs.readFile(path, { encoding: 'utf8' }))
  if (value instanceof Error || value === null || value === undefined) return null
  return value instanceof Uint8Array ? decoder.decode(value) : String(value)
}
const write_text = async (fs, path, text) => {
  const value = await attempt(() => fs.writeFile(path, text))
  return value instanceof Error ? value : null
}
const exists = async (fs, path) => {
  const value = await attempt(() => fs.stat(path))
  return value !== null && value !== undefined && !(value instanceof Error)
}
const read_only_error = (error) => {
  const code = error?.errno ?? error?.code
  if (['EROFS', 'EACCES', 'EPERM', 'ENOENT'].includes(code)) return true
  return /read-only|permission denied|not permitted|no such file/i.test(String(error?.message ?? ''))
}
const self_identity = async (fs, options) => {
  const status = await read_text(fs, '/proc/self/status'),
    uid_match = /^Uid:\s+(\d+)/m.exec(status ?? ''),
    gid_match = /^Gid:\s+(\d+)/m.exec(status ?? '')
  const fallback = options.uid ?? env('UID')
  const uid = Number.isInteger(options.uid)
    ? options.uid
    : uid_match !== null
    ? Number(uid_match[1])
    : Number.parseInt(String(fallback ?? ''), 10)
  const gid = Number.isInteger(options.gid) ? options.gid : gid_match !== null ? Number(gid_match[1]) : null
  return { uid: Number.isFinite(uid) ? uid : null, gid: Number.isFinite(gid) ? gid : null }
}
const mode_writable = (info, identity) => {
  if (info === null || info === undefined) return false
  const mode = Number(info.mode ?? 0)
  if ((mode & 0o222) === 0) return false
  if (identity.uid === 0) return true
  if (info.uid !== undefined && Number(info.uid) === identity.uid && (mode & 0o200) !== 0) return true
  if (info.gid !== undefined && identity.gid !== null && Number(info.gid) === identity.gid && (mode & 0o020) !== 0) {
    return true
  }
  return (mode & 0o002) !== 0
}
export const parse_self_cgroup = (text) => {
  for (const line of String(text ?? '').split('\n')) {
    const parts = line.split(':')
    if (parts.length >= 3 && parts[0] === '0' && parts[1] === '') return parts.slice(2).join(':') || '/'
  }
  return null
}
export const limit_entries = (cgroup = {}) =>
  Object.entries(LIMIT_FILES)
    .filter(([key]) => cgroup[key] !== undefined && cgroup[key] !== null)
    .map(([key, file]) => ({ key, file, value: String(cgroup[key]) }))
const detect_writable = async (fs, own, present, identity, options) => {
  if (typeof options.writable === 'function') {
    const value = await attempt(() => options.writable(own, fs))
    return !(value instanceof Error) && value === true
  }
  if (options.writable === false) return false
  if (options.writable === true) return true
  if (!present) return false
  const info = await attempt(() => fs.stat(own))
  return info instanceof Error ? false : mode_writable(info, identity)
}
export const detect_cgroup = async (options = {}) => {
  const root = options.root ?? DEFAULT_ROOT, fs = fs_of(options)
  const controllers = await read_text(fs, `${root}/cgroup.controllers`)
  if (controllers === null) {
    return { available: false, mode: 'none', root, base: null, delegated: false, read_only: false }
  }
  const self_path = parse_self_cgroup(await read_text(fs, options.proc_cgroup ?? '/proc/self/cgroup')) ?? '/'
  const own = self_path === '/' ? root : `${root}${self_path}`
  const present = await exists(fs, `${own}/cgroup.procs`)
  const identity = await self_identity(fs, options),
    writable = await detect_writable(fs, own, present, identity, options)
  if (present && self_path !== '/' && writable) {
    return { available: true, mode: 'delegated', root, base: own, self_path, delegated: true, read_only: false }
  }
  if (writable === false && present) {
    return { available: true, mode: 'read-only', root, base: own, self_path, delegated: false, read_only: true }
  }
  if (identity.uid === 0) {
    return { available: true, mode: 'root', root, base: root, self_path, delegated: false, read_only: false }
  }
  return { available: true, mode: 'none', root, base: own, self_path, delegated: false, read_only: false }
}
const pid_of_text = (text) => {
  const pid = Number.parseInt(String(text ?? '').trim().split(/\s+/)[0], 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}
const kill_default = (
  pids,
  signal,
) => (pids.length === 0
  ? null
  : new Command('/bin/sh', { args: ['-c', `kill -${signal} ${pids.join(' ')}`] }).status().catch(the_error))
const make_adapter = (state, definition, options) => {
  const fs = fs_of(options), cgroup = definition?.cgroup ?? {}
  const adapter = {
    ...state,
    source: definition?.name ?? null,
    read_only: state.read_only === true,
    ensure: async () => {
      if (adapter.read_only || typeof state.dir !== 'string') return null
      if (state.mode === 'root') {
        const slice_dir = state.dir.slice(0, state.dir.lastIndexOf('/')),
          sliced = await attempt(() => fs.mkdir(slice_dir)).catch(the_error)
        if (sliced instanceof Error) {
          if (read_only_error(sliced)) adapter.read_only = true
          return read_only_error(sliced) ? null : sliced
        }
      }
      const made = await attempt(() => fs.mkdir(state.dir))
      if (!(made instanceof Error)) return null
      if (read_only_error(made)) adapter.read_only = true
      return read_only_error(made) ? null : made
    },
    apply_limits: async (limits = cgroup) => {
      if (adapter.read_only || typeof state.dir !== 'string') return null
      for (const entry of limit_entries(limits)) {
        const error = await write_text(fs, `${state.dir}/${entry.file}`, `${entry.value}\n`)
        if (error !== null) {
          if (read_only_error(error)) adapter.read_only = true
          return read_only_error(error) ? null : error
        }
      }
      return null
    },
    add_pid: async (pid) => {
      if (adapter.read_only || typeof state.dir !== 'string') return null
      const number = Number(pid)
      if (!Number.isInteger(number) || number <= 0) return null
      const error = await write_text(fs, `${state.dir}/cgroup.procs`, `${number}\n`)
      return error !== null && read_only_error(error) ? null : error
    },
    pids: async () => {
      if (typeof state.dir !== 'string') return []
      const text = await read_text(fs, `${state.dir}/cgroup.procs`)
      return String(text ?? '').split('\n').map((line) => Number.parseInt(line.trim(), 10)).filter((pid) =>
        Number.isInteger(pid) && pid > 0
      )
    },
    sweep: async (signal = 'SIGKILL', sweep_options = {}) => {
      if (adapter.read_only) return []
      const self = sweep_options.self_pid ?? pid_of_text(await read_text(fs, '/proc/self/stat')),
        pids = (await adapter.pids()).filter((pid) => pid !== self)
      if (pids.length === 0) return []
      const kill = sweep_options.kill ?? options.kill ?? ((targets, sig) => kill_default(targets, sig)),
        result = await attempt(() => kill(pids, signal))
      return result instanceof Error ? [] : pids
    },
    remove: async () => {
      if (adapter.read_only || typeof state.dir !== 'string') return null
      const value = await attempt(() => fs.remove(state.dir, { recursive: true }))
      return value instanceof Error ? value : null
    },
  }
  return adapter
}
export const create_cgroup = async (definition, options = {}) => {
  const source = definition?.definition ?? definition
  if (options.enabled === false) return null
  const status = await detect_cgroup(options)
  if (!status.available || status.mode === 'none') return null
  const name = options.name ?? source?.name
  if (typeof name !== 'string' || name === '') return null
  if (status.mode === 'read-only') return make_adapter({ ...status, dir: null }, source, options)
  const slice = source?.cgroup?.slice ?? SLICES[source?.scope ?? 'session'] ?? 'dominux.slice'
  const dir = options.dir ??
    (status.mode === 'root'
      ? `${status.root}/${slice}/dominux-${name}.service`
      : `${status.base}/dominux-${name}.service`)
  return make_adapter({ ...status, dir }, source, options)
}
