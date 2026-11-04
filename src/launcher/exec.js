// exec — turn a materialised command into an argv and start it, or run the
// file verb in-process. The verbs are declarative: a desktop action carries its
// own Exec string, everything else is dispatched by action id here.

import { Command } from 'rt:process'
import { collection_targets } from './catalogs/collections.js'
import { expand_fields, split_exec } from './catalogs/desktop-entry.js'
import { basename } from './catalogs/files.js'
import {
  archive_argv,
  copy_entry,
  duplicate_entry,
  join,
  move_entry,
  rename_entry,
  trash_entry,
} from './files.js'

const DEFAULT_TERMINAL = Object.freeze(['xterm'])
const SHELL_TERMINAL_FLAG = '-e'
const OPEN_COMMAND = 'xdg-open'
// A background job reparents to init, so the runtime's child handle settles at
// once instead of pinning this process for the lifetime of the application.
const DETACH = 'exec "$@" >/dev/null 2>&1 &'

const the_null = () => null
const the_true = () => true
const the_false = () => false
const the_error = (error) => error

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

const open_path_argv = ({ object }) => (path_of(object) === '' ? null : [OPEN_COMMAND, path_of(object)])

const collection_argv = ({ object }) => {
  const payload = data(object)
  const paths = Array.isArray(payload.paths) ? payload.paths : []
  if (payload.query !== null && payload.query !== undefined && payload.query !== '') return null
  return paths.length === 0 ? null : [OPEN_COMMAND, String(paths[0])]
}

const compress_argv = ({ object }) => (path_of(object) === '' ? null : archive_argv(path_of(object)))

const VERBS = Object.freeze({
  open: open_argv,
  'open-with': open_with_argv,
  run: run_argv,
  'run-in-terminal': run_terminal_argv,
  ssh: ssh_argv,
  reveal: reveal_argv,
  play: open_path_argv,
  view: open_path_argv,
  edit: open_path_argv,
  compress: compress_argv,
  'collection-run': collection_argv,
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

const field_value = (fields, name) => {
  if (Array.isArray(fields)) return fields.find((field) => field?.name === name)?.value
  return fields?.[name]
}

const missing_destination = () => new Error('the verb needs a destination folder')

const copy_verb = (command, options) => {
  const destination = path_of(command.indirect)
  if (destination === '') return Promise.resolve(missing_destination())
  const from = path_of(command.object)
  return copy_entry(from, join(destination, basename(from)), options.io).then(the_true, the_false)
}

const move_verb = (command, options) => {
  const destination = path_of(command.indirect)
  if (destination === '') return Promise.resolve(missing_destination())
  const from = path_of(command.object)
  return move_entry(from, join(destination, basename(from)), options.io).then(the_true, the_false)
}

const rename_verb = (command, options) => {
  const name = field_value(command.fields, 'name')
  if (String(name ?? '').trim() === '') return Promise.resolve(new Error('rename needs a new name'))
  return rename_entry(path_of(command.object), name, options.io).then(the_true, the_false)
}

const duplicate_verb = (command, options) =>
  duplicate_entry(path_of(command.object), options.io).then(the_true, the_false)

const trash_verb = (command, options) =>
  trash_entry(path_of(command.object), {
    io: options.io,
    dataHome: options.dataHome,
    now: options.now,
  }).then(the_true, the_false)

const compress_verb = (command, options) => launch(compress_argv(command), options)

const FILE_VERBS = Object.freeze({
  copy: copy_verb,
  move: move_verb,
  rename: rename_verb,
  duplicate: duplicate_verb,
  trash: trash_verb,
  compress: compress_verb,
})

const run_collection = async (command, options = {}) => {
  if (typeof options.browse !== 'function') return false
  const paths = await collection_targets(command.object, options)
  const query = String(data(command.object).query ?? '')
  const path = paths[0] ?? null
  if (query === '' && path === null) return false
  return Promise.resolve(options.browse(Object.freeze({ collection: command.object, query, paths, path }))).then(
    the_true,
    the_false,
  )
}

const dispatch = (command, options) => {
  const id = command?.action?.id ?? ''
  if (FILE_VERBS[id] !== undefined) return FILE_VERBS[id](command, options)
  if (id === 'collection-run') return run_collection(command, options)
  return launch(argv_for(command, options), options)
}

export const perform = (command, options = {}) =>
  Promise.resolve()
    .then(() => dispatch(command, options))
    .catch(the_error)
