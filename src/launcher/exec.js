import { Command } from 'rt:process'
import { appendFile } from 'rt:io'
import { collection_targets } from './catalogs/collections.js'
import { expand_fields, split_exec } from './catalogs/desktop-entry.js'
import { basename } from './catalogs/files.js'
import {
  archive_argv,
  archive_path,
  copy_entry,
  duplicate_entry,
  join,
  move_entry,
  rename_entry,
  trash_entry,
} from './files.js'
import { create_object } from './model.js'
import { typed_object } from './scope.js'
import { as_false, as_true, the_error, the_null } from '../async.js'
const DEFAULT_TERMINAL = Object.freeze(['xterm']), DETACH = 'exec "$@" >/dev/null 2>&1 &'
const data = (object) => object?.payload ?? {}
const path_of = (object) => String(data(object).path ?? '')
const field_map = (fields) => {
  if (Array.isArray(fields)) {
    return Object.fromEntries(fields.map((field) => [String(field?.name ?? ''), String(field?.value ?? '')]))
  }
  return fields !== null && typeof fields === 'object' ? fields : {}
}
const template_value = (token, command) => {
  const object = command.object ?? {}, indirect = command.indirect ?? null, payload = data(object)
  if (token.startsWith('field:')) return String(field_map(command.fields)[token.slice(6)] ?? '')
  if (token === 'path') return path_of(object)
  if (token === 'label' || token === 'name') return String(object.label ?? '')
  if (token === 'detail') return String(object.detail ?? '')
  if (token === 'type') return String(object.type ?? '')
  if (token === 'arg') return indirect === null ? '' : path_of(indirect) || String(indirect.label ?? '')
  if (token === 'arg_path') return indirect === null ? '' : path_of(indirect)
  if (token === 'arg_label') return indirect === null ? '' : String(indirect.label ?? '')
  if (token === 'query') return String(payload.query ?? '')
  return null
}
const expand_token = (text, command) =>
  String(text).replace(/\{([a-zA-Z_][a-zA-Z0-9_:]*)\}/g, (whole, token) => {
    const value = template_value(token, command)
    return value === null ? whole : value
  })
const command_argv = (command) =>
  command?.action?.command === null || command?.action?.command === undefined
    ? null
    : command.action.command.map((part) => expand_token(part, command))
const dirname = (path) => {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/' : path.slice(0, cut)
}
const in_terminal = (argv, options = {}) => [...(options.terminal ?? DEFAULT_TERMINAL), '-e', ...argv]
const desktop_argv = (object, exec, indirect, options) => {
  const payload = data(object),
    file = indirect !== null ? path_of(indirect) : object.type === 'application' ? '' : path_of(object),
    argv = expand_fields(split_exec(exec), {
      name: object.label,
      icon: object.icon,
      path: payload.path ?? '',
      file: file === '' ? null : file,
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
  const declared = command_argv(command)
  if (declared !== null) return declared[0] === '' || declared[0] === undefined ? null : declared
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
const result_of = (path, source_type = 'file') =>
  typed_object({ path, label: basename(path), folder: source_type === 'folder', source: 'transform' })
const result_after = (work, path_of_result, source_type) =>
  work.then(
    (ok) => (ok === true ? result_of(path_of_result(), source_type) : false),
    as_false,
  )
const transfer_verb = (action) => (command, options) => {
  const destination = path_of(command.indirect)
  if (destination === '') return missing_destination()
  const from = path_of(command.object), to = join(destination, basename(from))
  return result_after(action(from, to, options.io), () => to, command.object.type)
}
const rename_verb = (command, options) => {
  const name = field_value(command.fields, 'name')
  if (String(name ?? '').trim() === '') return Promise.resolve(new Error('rename needs a new name'))
  const from = path_of(command.object), to = join(dirname(from), String(name).trim())
  return result_after(rename_entry(from, name, options.io), () => to, command.object.type)
}
const duplicate_verb = (command, options) => {
  const from = path_of(command.object), to = `${from} copy`
  return result_after(duplicate_entry(from, options.io), () => to, command.object.type)
}
const compress_verb = (command, options) => {
  const path = path_of(command.object)
  if (path === '') return Promise.resolve(false)
  return result_after(launch(archive_argv(path), options), () => archive_path(path), 'file')
}
const text_value = (object) => String(data(object).text ?? object?.label ?? '')
const text_result = (text) =>
  create_object({
    id: `text:${text}`,
    type: 'text',
    label: text,
    detail: 'text',
    keywords: ['text'],
    source: 'transform',
    payload: Object.freeze({ text }),
  })
const append_text = async (command, options) => {
  const path = path_of(command.indirect)
  if (path === '') return new Error('append-text needs a file')
  const append = typeof options?.appendFile === 'function' ? options.appendFile : appendFile
  const ok = await append(path, text_value(command.object)).then(as_true, as_false)
  return ok ? result_of(path, command.object.type) : false
}
const TEXT_VERBS = Object.freeze({
  'encode-url': (command) => Promise.resolve(text_result(encodeURIComponent(text_value(command.object)))),
  'uppercase-text': (command) => Promise.resolve(text_result(text_value(command.object).toUpperCase())),
  'lowercase-text': (command) => Promise.resolve(text_result(text_value(command.object).toLowerCase())),
  'append-text': append_text,
})
const FILE_VERBS = Object.freeze({
  copy: transfer_verb(copy_entry),
  move: transfer_verb(move_entry),
  rename: rename_verb,
  duplicate: duplicate_verb,
  trash: (command, options) =>
    trash_entry(path_of(command.object), { io: options.io, dataHome: options.dataHome, now: options.now }).then(
      as_true,
      as_false,
    ),
  compress: compress_verb,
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
const plugin_run = (command, options) =>
  Promise.resolve().then(() => command.action.run(command, options)).then(
    (result) => result === undefined || result === null ? true : result,
    the_error,
  )
const dispatch = (command, options) => {
  const id = command?.action?.id ?? ''
  if (typeof command?.action?.run === 'function') return plugin_run(command, options)
  if (TEXT_VERBS[id] !== undefined) return TEXT_VERBS[id](command, options)
  if (FILE_VERBS[id] !== undefined) return FILE_VERBS[id](command, options)
  return id === 'collection-run' ? run_collection(command, options) : launch(argv_for(command, options), options)
}
export const perform = (command, options = {}) =>
  Promise.resolve().then(() => dispatch(command, options)).catch(the_error)
