// children — spawn a session child with the sanitized env and supervise them.

import { Command } from 'rt:process'
import { appendFile } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { env_prefix } from './env.js'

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

export const supervise = async (children, service) => {
  const stopped = { signal: null }
  const stop = (signal) => {
    if (stopped.signal !== null) return
    stopped.signal = signal
    for (const child of children) kill_quietly(child, 'SIGTERM')
  }
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  effect(() => {
    if (interrupt.value > 0) stop('SIGINT')
    if (terminate.value > 0) stop('SIGTERM')
  })
  const first = await Promise.race(children.map((child) => child.status.then((status) => ({ child, status }))))
  for (const child of children) kill_quietly(child, 'SIGTERM')
  if (stopped.signal !== null) return 0
  const label = first.child === children[0] ? 'server' : 'session child'
  const detail = first.status.code ?? first.status.signal ?? 'unknown'
  console.error(`dominux: ${label} exited (${detail})`)
  const code = first.status.code ?? 1
  if (!service) return code
  return first.status.success ? 0 : 1
}
