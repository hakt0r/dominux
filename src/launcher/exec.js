// exec — turn a materialised command into an argv and start it. The verbs are
// declarative: a desktop action carries its own Exec string, everything else is
// dispatched by action id here.

import { Command } from 'rt:process'
import { expand_fields, split_exec } from './catalogs/desktop-entry.js'

const DEFAULT_TERMINAL = Object.freeze(['xterm'])
const SHELL_TERMINAL_FLAG = '-e'
const OPEN_COMMAND = 'xdg-open'
// A background job reparents to init, so the runtime's child handle settles at
// once instead of pinning this process for the lifetime of the application.
const DETACH = 'exec "$@" >/dev/null 2>&1 &'

const the_null = () => null
const the_true = () => true
const the_false = () => false

const data = (object) => object?.payload ?? {}
const path_of = (object) => String(data(object).path ?? '')

const dirname = (path) => {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}

const in_terminal = (argv, options = {}) =>
  [...(options.terminal ?? DEFAULT_TERMINAL), SHELL_TERMINAL_FLAG, ...argv]

const desktop_argv = (object, exec, indirect, options) => {
  const payload = data(object)
  const argv = expand_fields(split_exec(exec), {
    name: object.label,
    icon: object.icon,
    path: payload.path ?? '',
    file: indirect === null ? null : path_of(indirect),
  })
  if (argv.length === 0) return null
  return payload.terminal === true ? in_terminal(argv, options) : argv
}

const open_argv = ({ object, options }) => {
  if (object.type === 'application') return desktop_argv(object, data(object).exec ?? '', null, options)
  return path_of(object) === '' ? null : [OPEN_COMMAND, path_of(object)]
}

const open_with_argv = ({ object, indirect, options }) =>
  indirect === null ? null : desktop_argv(indirect, data(indirect).exec ?? '', object, options)

const run_argv = ({ object }) => (path_of(object) === '' ? null : [path_of(object)])

const run_terminal_argv = ({ object, options }) =>
  path_of(object) === '' ? null : in_terminal([path_of(object)], options)

const ssh_argv = ({ object, indirect }) => [
  'ssh',
  object.label,
  ...(indirect === null ? [] : [String(indirect.label ?? indirect.payload?.path ?? '')]),
]

const reveal_argv = ({ object }) => (path_of(object) === '' ? null : [OPEN_COMMAND, dirname(path_of(object))])

const VERBS = Object.freeze({
  open: open_argv,
  'open-with': open_with_argv,
  run: run_argv,
  'run-in-terminal': run_terminal_argv,
  ssh: ssh_argv,
  reveal: reveal_argv,
})

export const argv_for = (command, options = {}) => {
  if (command?.action?.exec !== undefined && command.action.exec !== null) {
    return desktop_argv(command.object, command.action.exec, command.indirect, options)
  }
  const verb = VERBS[command?.action?.id ?? '']
  return verb === undefined ? null : verb({ ...command, options })
}

const spawn_argv = (argv) => {
  const [program, ...args] = argv
  return new Command('sh', {
    args: ['-c', DETACH, 'sh', program, ...args],
    stdin: 'null',
    stdout: 'null',
    stderr: 'null',
  }).spawn()
}

export const launch = async (argv, { spawn = spawn_argv } = {}) => {
  if (!Array.isArray(argv) || argv.length === 0) return false
  if (typeof argv[0] !== 'string' || argv[0] === '') return false
  const spawned = await Promise.resolve()
    .then(() => spawn(argv))
    .then((child) => ({ child: child ?? null }), the_null)
  if (spawned === null) return false
  const status = spawned.child?.status
  if (status !== undefined && status !== null && typeof status.then === 'function') {
    await status.then(the_true, the_false)
  }
  return true
}

export const perform = (command, options = {}) => launch(argv_for(command, options), options)
