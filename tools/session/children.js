// children — spawn a session child with the sanitized env and supervise them.
// Only the server, the window manager and the session apps are fatal; a session
// daemon that dies is restarted a few times instead of taking the desktop down.

import { Command } from 'rt:process'
import { appendFile } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { env_prefix } from './env.js'

const MAX_RESTARTS = 3
const RESTART_MS = 1000
const PUMP_RETRY_MS = 250
const SETTLE_MS = 2000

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

const settle_within = (entry, ms) =>
  Promise.race([
    settled(entry),
    new Promise((resolve) => setTimeout(resolve, ms)).then(() => null),
  ])

export const supervise = async (entries, service) => {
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
  effect(() => {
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
    }, RESTART_MS * entry.attempts)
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

  for (const entry of entries) track(entry)
  await done
  for (const entry of entries) kill_quietly(entry.child, 'SIGTERM')
  await Promise.all(entries.map(observe_exit))
  if (stopped.signal !== null) return 0
  const detail = describe_status(ended.status)
  console.error(`dominux: session ended by ${ended.entry.id} (${detail})`)
  if (!service) return ended.status?.code ?? 1
  return ended.status?.success === true ? 0 : 1
}
