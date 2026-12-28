import { Command } from 'rt:process'
import { readFile, readDir, env } from 'rt:io'
import { pump } from './log.js'
import { spawn_activated } from '../backend/sock.js'

const the_error = (error) => error
const as_ignored = () => null
const as_empty = () => []
const as_zero = () => 0

export const real_clock = Object.freeze({
  now: () => Date.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (id) => clearTimeout(id),
})

export const as_status = (status) => ({
  code: status?.code ?? null,
  signal: status?.signal ?? null,
  success: status?.success === true,
})

export const describe_status = (status) =>
  `code=${status?.code ?? 'none'} signal=${status?.signal ?? 'none'}`

export const settle_status = (child) =>
  Promise.resolve(child?.status).then(as_status, () => ({ code: null, signal: null, success: false }))

export const kill_child = (child, signal = 'SIGTERM') =>
  Promise.resolve().then(() => child?.kill?.(signal)).catch(as_ignored)

export const race_timeout = (promise, ms, clock = real_clock) => {
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = clock.setTimeout(() => resolve(null), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clock.clearTimeout(timer))
}

export const stop_child = async (child, options = {}) => {
  const clock = options.clock ?? real_clock
  const status = options.status ?? settle_status(child)
  const send = options.kill ?? kill_child
  const signal = options.signal ?? 'SIGTERM'
  await Promise.resolve().then(() => send(child, signal)).catch(the_error)
  const first = await race_timeout(status, options.timeoutMs ?? 5000, clock)
  if (first !== null) return first
  await Promise.resolve().then(() => send(child, 'SIGKILL')).catch(the_error)
  const second = await race_timeout(status, options.killTimeoutMs ?? 2000, clock)
  return second ?? { code: null, signal: 'SIGKILL', success: false }
}

export const argv_of = (unit) => {
  if (Array.isArray(unit?.argv) && unit.argv.length > 0) return unit.argv.map(String)
  const exec = unit?.exec ?? unit?.definition?.exec ?? null
  if (typeof exec?.binary === 'string' && exec.binary !== '') return [exec.binary, ...(exec.args ?? []).map(String)]
  return null
}

export const spawn_process = async (unit, context = {}) => {
  const argv = argv_of(unit)
  if (argv === null) return new Error('service has no executable argv')
  const options = {
    args: argv.slice(1),
    cwd: context.cwd ?? null,
    env: context.env ?? {},
    clearEnv: false,
    stdin: 'null',
    stdout: 'piped',
    stderr: 'piped',
  }
  const child = Array.isArray(context.fds) && context.fds.length > 0
    ? await spawn_activated({ argv, env: context.env ?? {}, cwd: context.cwd ?? '', fds: context.fds }, context.sock_options)
    : await Promise.resolve().then(() => new Command(argv[0], options).spawn()).catch(the_error)
  if (child instanceof Error) return child
  if (context.log_file !== undefined && context.log_file !== null) {
    pump(child.stdout, context.log_file).catch(the_error)
    pump(child.stderr, context.log_file).catch(the_error)
  }
  return child
}

const cgroup_paths = (text) =>
  text.trim().split('\n').map((line) => line.split(':').slice(2).join(':')).filter((path) => path !== '')

const cgroup_of = (pid) =>
  readFile(`/proc/${pid}/cgroup`, { encoding: 'utf8' }).then(cgroup_paths, as_empty)

const SWEEP_PATH = /\/dominux\.service$/

const own_cgroup = () => cgroup_of('self').then((paths) => paths.filter((path) => SWEEP_PATH.test(path)))

const read_self_pid = () =>
  new Command('/bin/sh', { args: ['-c', 'echo $PPID'], stdout: { encoding: 'utf8' } })
    .output()
    .then((result) => Number.parseInt(String(result.stdout ?? '').trim(), 10), as_zero)

const member_pids = async (paths) => {
  const own = new Set(paths)
  const entries = await readDir('/proc').catch(as_empty)
  const pids = entries.map((entry) => Number(entry.name)).filter((pid) => Number.isInteger(pid) && pid > 0)
  const rows = await Promise.all(pids.map(async (pid) => [pid, await cgroup_of(pid)]))
  return rows.filter(([, group]) => group.some((path) => own.has(path))).map(([pid]) => pid)
}

// A daemonised child reparents to init and leaves the tracked set while staying
// in the unit's cgroup; only the service's own cgroup is swept.
export const sweep_cgroup = async (signal = 'SIGKILL') => {
  if (!env('INVOCATION_ID')) return null
  const paths = await own_cgroup()
  if (paths.length === 0) return null
  const self = await read_self_pid()
  if (self <= 0) return null
  const members = await member_pids(paths)
  const targets = members.filter((pid) => pid !== self)
  if (targets.length === 0) return null
  return new Command('/bin/sh', { args: ['-c', `kill -${signal} ${targets.join(' ')}`] }).status().catch(as_ignored)
}
