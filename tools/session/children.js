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

export const spawn_shell = (command, env) =>
  new Command('/bin/sh', {
    args: ['-c', `${env_prefix(env.unset)}${command}`],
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

export const pump = async (stream, log) => {
  if (stream === null) return
  for await (const line of stream.lines()) await appendFile(log, `${line}\n`)
}

const as_status = (status) => ({
  code: status?.code ?? null,
  signal: status?.signal ?? null,
  success: status?.success === true,
})

const settled = (entry) =>
  Promise.resolve(entry.child.status).then(as_status, () => ({ code: null, signal: null, success: false }))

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

  const track = (entry) => {
    settled(entry).then((status) => {
      if (stopped.signal !== null) return
      if (entry.fatal) {
        if (ended.entry !== null) return
        ended.entry = entry
        ended.status = status
        finish()
        return
      }
      console.error(`dominux: ${entry.id} exited (${status.code ?? status.signal ?? 'unknown'})`)
      if (typeof entry.respawn === 'function') restart(entry)
    })
  }

  for (const entry of entries) track(entry)
  await done
  for (const entry of entries) kill_quietly(entry.child, 'SIGTERM')
  if (stopped.signal !== null) return 0
  const detail = ended.status?.code ?? ended.status?.signal ?? 'unknown'
  console.error(`dominux: ${ended.entry.id} exited (${detail})`)
  if (!service) return ended.status?.code ?? 1
  return ended.status?.success === true ? 0 : 1
}
