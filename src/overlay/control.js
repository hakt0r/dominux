import { Command } from 'rt:process'
import { env, readFile } from 'rt:io'
import { inspect_base, inspect_name } from '../inspect/paths.js'
import { pid_alive } from '../inspect/pid.js'
import { read_snapshots, remove_snapshot } from '../inspect/snapshot.js'
import { the_error, the_null } from '../async.js'

const SPAWN_SCRIPT = 'if command -v setsid >/dev/null 2>&1; then setsid "$@" >/dev/null 2>&1 </dev/null & else "$@" >/dev/null 2>&1 </dev/null & fi'
const KILL_SCRIPT = 'kill -TERM "$1" 2>/dev/null || true'
const WAIT_MS = 1500
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const overlay_of = async (base) => {
  const records = await read_snapshots(base).catch(() => [])
  const record = records.find((entry) => entry.kind === 'overlay') ?? null
  if (record === null) return null
  const pid = Number(record.pid) || 0
  return { record, pid, alive: await pid_alive(pid) }
}
const command_pid_of = async (pid) => {
  const text = await readFile(`/proc/${pid}/cmdline`).catch(the_null)
  return text === null ? '' : new TextDecoder().decode(text).split('\0').join(' ')
}
const is_overlay_process = async (pid) => {
  const command = await command_pid_of(pid)
  return command.includes('overlay') && command.includes('--run')
}
const wait_running = async (base, timeout = WAIT_MS) => {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    const current = await overlay_of(base)
    if (current !== null && current.alive) return current
    await sleep(50)
  }
  return null
}
const wait_stopped = async (pid, timeout = WAIT_MS) => {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (!await pid_alive(pid)) return true
    await sleep(50)
  }
  return false
}
export const overlay_status = async ({ base = inspect_base() } = {}) => {
  const current = await overlay_of(base)
  if (current === null || !current.alive || !await is_overlay_process(current.pid)) return { running: false, pid: null }
  return { running: true, ...current.record, pid: current.pid }
}
export const overlay_stop = async ({ base = inspect_base() } = {}) => {
  const current = await overlay_of(base)
  if (current === null || !current.alive) {
    await remove_snapshot(base, inspect_name('overlay'))
    return { running: false, pid: null }
  }
  if (!await is_overlay_process(current.pid)) {
    await remove_snapshot(base, inspect_name('overlay'))
    return { running: false, pid: null }
  }
  await new Command('sh', {
    args: ['-c', KILL_SCRIPT, 'sh', String(current.pid)],
    stdin: 'null',
    stdout: 'null',
    stderr: 'null',
  }).status().catch(the_error)
  await wait_stopped(current.pid)
  await remove_snapshot(base, inspect_name('overlay'))
  return { running: false, pid: null }
}
export const overlay_start = async ({ base = inspect_base(), exe, argv = null, display = env('DISPLAY') ?? ':1', spawn = null } = {}) => {
  const current = await overlay_status({ base })
  if (current.running) return current
  const command = Array.isArray(argv) ? argv.map(String) : typeof exe === 'string' && exe !== '' ? [exe] : []
  if (command.length === 0 || command[0] === '') return { running: false, error: 'cannot resolve the dominux executable' }
  const args = [...command.slice(1), 'overlay', '--run', '--display', String(display), '--dir', base]
  const launch = spawn ?? (() => new Command('sh', {
    args: ['-c', SPAWN_SCRIPT, 'sh', command[0], ...args],
    stdin: 'null',
    stdout: 'null',
    stderr: 'null',
  }).status().catch(the_error))
  const result = await Promise.resolve().then(launch).catch(the_error)
  if (result instanceof Error || result === false || result?.success === false) {
    return { running: false, error: result instanceof Error ? result.message : 'overlay spawn failed' }
  }
  const started = await wait_running(base)
  return started === null ? { running: false, error: 'overlay did not start (is DISPLAY reachable?)' } : {
    running: true,
    ...started.record,
    pid: started.pid,
  }
}
export const overlay_toggle = async (options = {}) => {
  const current = await overlay_status({ base: options.base ?? inspect_base() })
  return current.running ? overlay_stop(options) : overlay_start(options)
}
