// children — spawn a session child with the sanitized env and supervise them.
// Only the server, the window manager and the session apps are fatal; a session
// daemon that dies is restarted a few times instead of taking the desktop down.

import { Command } from 'rt:process'
import { appendFile, readFile, readDir, env } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { env_prefix } from './env.js'

const MAX_RESTARTS = 12
const RESTART_MS = 2000
const RESTART_CAP_MS = 8000
const PUMP_RETRY_MS = 250
const SETTLE_MS = 2000
const STOP_GRACE_MS = 1000

const SHELL_META = /[;&|<>`\n]|\$\(|\$\{/

// A single command is exec'd so SIGTERM reaches it, not the shell wrapper. A
// user-supplied compound command keeps the shell and is a best-effort stop.
const exec_prefix = (command) => (SHELL_META.test(command) ? '' : 'exec ')

export const shell_command = (command, env) => `${exec_prefix(command)}${env_prefix(env.unset)}${command}`

export const spawn_shell = (command, env) =>
  new Command('/bin/sh', {
    args: ['-c', shell_command(command, env)],
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    env: env.set,
  }).spawn()

export const kill_quietly = (child, signal = 'SIGTERM') => {
  try {
    child.kill(signal)
  } catch {}
}

const as_ended = () => true
const as_interrupted = () => false

const drain_once = async (stream, log) => {
  for await (const line of stream.lines()) await appendFile(log, `${line}\n`)
  return true
}

// An idle child is not a dead pipe. A read may time out and be retried; only a
// clean end-of-stream finishes the pump, so the agent's next write is not a
// SIGPIPE against a reader that gave up.
const pump_until_eof = async (stream, log) => {
  const ended = await drain_once(stream, log).then(as_ended, as_interrupted)
  if (ended === true) return null
  await new Promise((resolve) => setTimeout(resolve, PUMP_RETRY_MS))
  return pump_until_eof(stream, log)
}

export const pump = (stream, log) =>
  stream === null || stream === undefined ? Promise.resolve(null) : pump_until_eof(stream, log)

const as_status = (status) => ({
  code: status?.code ?? null,
  signal: status?.signal ?? null,
  success: status?.success === true,
})

export const describe_status = (status) =>
  `code=${status?.code ?? 'none'} signal=${status?.signal ?? 'none'}`

const settled = (entry) =>
  Promise.resolve(entry.child.status).then(as_status, () => ({ code: null, signal: null, success: false }))

const settle_within = (entry, ms) => {
  let timer = null
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms) })
  return Promise.race([settled(entry), timeout]).finally(() => clearTimeout(timer))
}

const signal_entries = (entries, signal) => {
  for (const entry of entries) kill_quietly(entry.child, signal)
}

const settle_all = (entries, ms) => Promise.all(entries.map((entry) => settle_within(entry, ms)))

const as_empty = () => []
const as_zero = () => 0
const as_ignored = () => null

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

// A daemonised child (gnome-keyring-daemon --daemonize) reparents to init and
// leaves the tracked set while staying in the unit's cgroup. Sweeping the
// cgroup is the only way to stop it before systemd's TimeoutStopSec. Only the
// dominux service's own cgroup is swept, so a terminal session or a service
// that merely spawned us is never touched.
const sweep_cgroup = async (signal) => {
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

const stop_children = async (entries, observe_exit, sweep) => {
  signal_entries(entries, 'SIGTERM')
  await settle_all(entries, STOP_GRACE_MS)
  signal_entries(entries, 'SIGKILL')
  if (sweep) await sweep_cgroup('SIGKILL')
  return Promise.all(entries.map(observe_exit))
}

export const supervise = async (entries, service, { sweep = true } = {}) => {
  const stopped = { signal: null }
  const ended = { entry: null, status: null }
  let finish = () => {}
  const done = new Promise((resolve) => { finish = resolve })

  const stop = (signal) => {
    if (stopped.signal !== null) return
    stopped.signal = signal
    for (const entry of entries) kill_quietly(entry.child, 'SIGTERM')
    finish()
  }
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  const stop_effect = effect(() => {
    if (interrupt.value > 0) stop('SIGINT')
    if (terminate.value > 0) stop('SIGTERM')
  })

  const restart = (entry) => {
    entry.attempts += 1
    if (entry.attempts > MAX_RESTARTS) {
      console.error(`dominux: ${entry.id} exited; giving up after ${MAX_RESTARTS} restarts`)
      return
    }
    setTimeout(() => {
      if (stopped.signal !== null || ended.entry !== null) return
      entry.child = entry.respawn()
      console.error(`dominux: restarted ${entry.id}`)
      track(entry)
    }, Math.min(RESTART_MS * entry.attempts, RESTART_CAP_MS))
  }

  const reported = new Set()

  const report_exit = (entry, pid, status) => {
    if (reported.has(pid)) return null
    reported.add(pid)
    console.error(`dominux: ${entry.id} pid=${pid} exited (${describe_status(status)})`)
    return null
  }

  const track = (entry) => {
    const pid = entry.child.pid
    settled(entry).then((status) => {
      report_exit(entry, pid, status)
      if (stopped.signal !== null) return
      if (entry.fatal) {
        if (ended.entry !== null) return
        ended.entry = entry
        ended.status = status
        finish()
        return
      }
      if (typeof entry.respawn === 'function') restart(entry)
    })
  }

  // Teardown must observe every child, including the server; otherwise the
  // runner exits before the server's pid/status is known and the death that
  // caused the session to end is invisible.
  const observe_exit = async (entry) => {
    const pid = entry.child.pid
    const status = await settle_within(entry, SETTLE_MS)
    if (status === null) {
      console.error(`dominux: ${entry.id} pid=${pid} still running after ${SETTLE_MS}ms`)
      return null
    }
    report_exit(entry, pid, status)
    return null
  }

  try {
    for (const entry of entries) track(entry)
    await done
    await stop_children(entries, observe_exit, sweep)
  } finally {
    stop_effect()
    interrupt.dispose?.()
    terminate.dispose?.()
  }
  if (stopped.signal !== null) return 0
  const detail = describe_status(ended.status)
  console.error(`dominux: session ended by ${ended.entry.id} (${detail})`)
  if (!service) return ended.status?.code ?? 1
  return ended.status?.success === true ? 0 : 1
}
