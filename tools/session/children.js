// children — spawn a session child with the sanitized env. Supervision lives
// in src/service/supervisor.js.

import { Command } from 'rt:process'
import { env_prefix } from './env.js'
import { pump } from '../../src/service/log.js'
import { describe_status } from '../../src/service/process.js'

const SHELL_META = /[;&|<>`\n]|\$\(|\$\{/

// A single command is exec'd so SIGTERM reaches it, not the shell wrapper. A
// user-supplied compound command keeps the shell and is a best-effort stop.
const exec_prefix = (command) => (SHELL_META.test(command) ? '' : 'exec ')

export const shell_command = (command, env) => `${exec_prefix(command)}${env_prefix(env.unset)}${command}`

export const spawn_shell = (command, env, options = {}) =>
  new Command('/bin/sh', {
    args: ['-c', shell_command(command, env)],
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
    env: env.set,
    ...options,
  }).spawn()

export const kill_quietly = (child, signal = 'SIGTERM') => {
  try {
    child.kill(signal)
  } catch {}
}

export { pump, describe_status }
