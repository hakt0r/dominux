import { Command } from 'rt:process'
import { collection_targets } from './catalogs/collections.js'
import { expand_fields, split_exec } from './catalogs/desktop-entry.js'
import { basename } from './catalogs/files.js'
import { archive_argv, copy_entry, duplicate_entry, join, move_entry, rename_entry, trash_entry } from './files.js'
import { as_false, as_true, the_error, the_null } from '../async.js'
const DEFAULT_TERMINAL = Object.freeze(['xterm']), DETACH = 'exec "$@" >/dev/null 2>&1 &'
const data = (object) => object?.payload ?? {}
const path_of = (object) => String(data(object).path ?? '')
const dirname = (path) => {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}
const in_terminal = (argv, options = {}) => [...(options.terminal ?? DEFAULT_TERMINAL), '-e', ...argv]
const desktop_argv = (object, exec, indirect, options) => {
  const payload = data(object),
    argv = expand_fields(split_exec(exec), {
      name: object.label,
      icon: object.icon,
      path: payload.path ?? '',
      file: indirect === null ? null : path_of(indirect),
    })
  if (argv.length === 0) return null
  return payload.terminal === true ? in_terminal(argv, options) : argv
}
const open_argv = ({ object, options }) =>
  object.type === 'application'
    ? desktop_argv(object, data(object).exec ?? '', null, options)
    : path_of(object) === ''
    ? null
    : ['xdg-open', path_of(object)]
const open_with_argv = ({ object, indirect, options }) =>
  indirect === null ? null : desktop_argv(indirect, data(indirect).exec ?? '', object, options)
const path_required = (argv_of) => ({ object, options, indirect }) =>
  path_of(object) === '' ? null : argv_of(path_of(object), indirect, options)
const ssh_argv = (
  { object, indirect },
) => ['ssh', object.label, ...(indirect === null ? [] : [String(indirect.label ?? indirect.payload?.path ?? '')])]
const collection_argv = ({ object }) => {
  const payload = data(object), paths = Array.isArray(payload.paths) ? payload.paths : []
  return payload.query !== null && payload.query !== undefined && payload.query !== '' || paths.length === 0
    ? null
    : ['xdg-open', String(paths[0])]
}
const VERBS = Object.freeze({
  open: open_argv,
  'open-with': open_with_argv,
  ssh: ssh_argv,
  'collection-run': collection_argv,
  run: path_required((path) => [path]),
  'run-in-terminal': path_required((path, _, options) => in_terminal([path], options)),
  reveal: path_required((path) => ['xdg-open', dirname(path)]),
  play: path_required((path) => ['xdg-open', path]),
  view: path_required((path) => ['xdg-open', path]),
  edit: path_required((path) => ['xdg-open', path]),
  compress: path_required((path) => archive_argv(path)),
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
  if (!Array.isArray(argv) || argv.length === 0 || typeof argv[0] !== 'string' || argv[0] === '') return false
  const spawned = await Promise.resolve().then(() => spawn(argv)).then((child) => ({ child: child ?? null }), the_null)
  if (spawned === null) return false
  const status = spawned.child?.status
  if (status !== undefined && status !== null && typeof status.then === 'function') {
    await status.then(as_true, as_false)
  }
  return true
}
const field_value = (fields, name) =>
  Array.isArray(fields) ? fields.find((field) => field?.name === name)?.value : fields?.[name]
const missing_destination = () => Promise.resolve(new Error('the verb needs a destination folder'))
const transfer_verb = (action) => (command, options) => {
  const destination = path_of(command.indirect)
  if (destination === '') return missing_destination()
  const from = path_of(command.object)
  return action(from, join(destination, basename(from)), options.io).then(as_true, as_false)
}
const rename_verb = (command, options) => {
  const name = field_value(command.fields, 'name')
  return String(name ?? '').trim() === ''
    ? Promise.resolve(new Error('rename needs a new name'))
    : rename_entry(path_of(command.object), name, options.io).then(as_true, as_false)
}
const FILE_VERBS = Object.freeze({
  copy: transfer_verb(copy_entry),
  move: transfer_verb(move_entry),
  rename: rename_verb,
  duplicate: (command, options) => duplicate_entry(path_of(command.object), options.io).then(as_true, as_false),
  trash: (command, options) =>
    trash_entry(path_of(command.object), { io: options.io, dataHome: options.dataHome, now: options.now }).then(
      as_true,
      as_false,
    ),
  compress: (command, options) =>
    launch(path_of(command.object) === '' ? null : archive_argv(path_of(command.object)), options),
})
const run_collection = async (command, options = {}) => {
  if (typeof options.browse !== 'function') return false
  const paths = await collection_targets(command.object, options),
    query = String(data(command.object).query ?? ''),
    path = paths[0] ?? null
  if (query === '' && path === null) return false
  return Promise.resolve(options.browse(Object.freeze({ collection: command.object, query, paths, path }))).then(
    as_true,
    as_false,
  )
}
const dispatch = (command, options) => {
  const id = command?.action?.id ?? ''
  if (FILE_VERBS[id] !== undefined) return FILE_VERBS[id](command, options)
  return id === 'collection-run' ? run_collection(command, options) : launch(argv_for(command, options), options)
}
export const perform = (command, options = {}) =>
  Promise.resolve().then(() => dispatch(command, options)).catch(the_error)
