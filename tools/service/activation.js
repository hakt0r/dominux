import { env, mkdir, remove, writeFile } from 'rt:io'
import { normalize } from '../../src/service/definition.js'
import { attempt, the_error } from '../../src/async.js'
import { error_of, print_of, show } from './output.js'
import { exec_start } from './render.js'
const ACTIVATABLE = new Set(['notify', 'sni'])
const DBUS_SERVICE_SECTION = 'D-BUS Service'
const text_of = (value) => (typeof value === 'string' ? value.trim() : '')
const home_of = (options) => options.home ?? env('HOME') ?? '/'
const xdg_data_home_of = (options) => {
  if (typeof options.xdg_data_home === 'string' && options.xdg_data_home !== '') return options.xdg_data_home
  const from_env = env('XDG_DATA_HOME')
  if (typeof from_env === 'string' && from_env !== '') return from_env
  return `${home_of(options)}/.local/share`
}
const sys_root_of = (options) =>
  typeof options.sys_root === 'string' && options.sys_root !== '' ? options.sys_root.replace(/\/+$/, '') : ''
const activation_dir = (options = {}) => {
  if (typeof options.dbus_service_dir === 'string' && options.dbus_service_dir !== '') return options.dbus_service_dir
  return `${sys_root_of(options)}${xdg_data_home_of(options)}/dbus-1/services`
}
const activation_target = (definition) => {
  if (definition === null || definition === undefined || typeof definition !== 'object') return null
  if (!ACTIVATABLE.has(definition.name) || definition.ready !== 'dbus-name') return null
  if ((definition.readyBus ?? 'session') !== 'session') return null
  const name = text_of(definition.readyName)
  return name === '' ? null : name
}
const activation_text = (definition, name, exec) =>
  [
    `[${DBUS_SERVICE_SECTION}]`,
    `Name=${name}`,
    `Exec=${exec}`,
    `SystemdService=dominux-${definition.name}.service`,
    `X-Dominux-Service=${definition.name}`,
    '',
  ].join('\n')
export const render_activation = (raw, options = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return { ok: false, errors: normalized.errors, warnings: normalized.warnings }
  const definition = normalized.definition
  const name = activation_target(definition)
  const exec = exec_start(definition, options)
  if (name === null || exec === null) {
    return {
      ok: false,
      errors: [{ field: 'name', message: `${definition.name} has no D-Bus activation mapping` }],
      warnings: [],
    }
  }
  return {
    ok: true,
    name: definition.name,
    bus_name: name,
    filename: `${name}.service`,
    text: activation_text(definition, name, exec),
  }
}
export const activation_files = (definitions = [], options = {}) => {
  const files = {}
  for (const raw of definitions) {
    const rendered = render_activation(raw, options)
    if (rendered.ok === true) files[rendered.filename] = rendered.text
  }
  return files
}
const writer_of = (options) => options.writeFile ?? writeFile
export const install_activation_files = async (options = {}) => {
  const files = activation_files(options.definitions ?? [], options)
  const dir = activation_dir(options)
  if (Object.keys(files).length > 0) await mkdir(dir).catch(the_error)
  for (const [filename, text] of Object.entries(files)) {
    const path = `${dir}/${filename}`
    show(options, `write ${path}`)
    if (options.dryRun === true) continue
    if (options.verbose === true) print_of(options)(text)
    const written = await attempt(() => writer_of(options)(path, text))
    if (written instanceof Error) {
      error_of(options)(`dominux: could not write ${path}: ${written.message}`)
      return 1
    }
  }
  return 0
}
export const uninstall_activation_files = async (options = {}) => {
  const files = activation_files(options.definitions ?? [], options)
  const dir = activation_dir(options)
  const remove_file = options.remove ?? remove
  for (const filename of Object.keys(files)) {
    const path = `${dir}/${filename}`
    show(options, `remove ${path}`)
    if (options.dryRun === true) continue
    await attempt(() => remove_file(path))
  }
  return 0
}
