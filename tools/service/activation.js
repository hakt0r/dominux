import { mkdir, writeFile, remove, env } from 'rt:io'
import { normalize } from '../../src/service/definition.js'
import { exec_start } from './render.js'
const the_error = (error) => error, ACTIVATABLE = new Set(['notify', 'sni']), DBUS_SERVICE_SECTION = 'D-BUS Service'
const text_of = (value) => (typeof value === 'string' ? value.trim() : ''), home_of = (options) => options.home ?? env('HOME') ?? '/'
const xdg_data_home_of = (options) => {
  if (typeof options.xdg_data_home === 'string' && options.xdg_data_home !== '') return options.xdg_data_home
  const from_env = env('XDG_DATA_HOME')
  if (typeof from_env === 'string' && from_env !== '') return from_env
  return `${home_of(options)}/.local/share`
}
const activation_dir = (options = {}) => {
  if (typeof options.dbus_service_dir === 'string' && options.dbus_service_dir !== '') return options.dbus_service_dir
  const root = typeof options.sys_root === 'string' && options.sys_root !== '' ? options.sys_root.replace(/\/+$/, '') : ''
  return `${root}${xdg_data_home_of(options)}/dbus-1/services`
}
const activation_target = (definition) => {
  if (definition === null || definition === undefined || typeof definition !== 'object') return null
  if (!ACTIVATABLE.has(definition.name) || definition.ready !== 'dbus-name') return null
  if ((definition.readyBus ?? 'session') !== 'session') return null
  const name = text_of(definition.readyName)
  return name === '' ? null : name
}
export const render_activation = (raw, options = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return { ok: false, errors: normalized.errors, warnings: normalized.warnings }
  const definition = normalized.definition, name = activation_target(definition), exec = exec_start(definition, options)
  if (name === null || exec === null) {
    return { ok: false, errors: [{ field: 'name', message: `${definition.name} has no D-Bus activation mapping` }], warnings: [] }
  }
  const text = [`[${DBUS_SERVICE_SECTION}]`, `Name=${name}`, `Exec=${exec}`,
    `SystemdService=dominux-${definition.name}.service`, `X-Dominux-Service=${definition.name}`, '',].join('\n')
  return { ok: true, name: definition.name, bus_name: name, filename: `${name}.service`, text }
}
export const activation_files = (definitions = [], options = {}) => {
  const files = {}
  for (const raw of definitions) {
    const rendered = render_activation(raw, options)
    if (rendered.ok === true) files[rendered.filename] = rendered.text
  }
  return files
}
const writer_of = (options) => options.writeFile ?? writeFile, printer_of = (options) => options.print ?? console.log
const error_of = (options) => options.error ?? console.error
const show = (options, text) => printer_of(options)(options.dryRun === true ? `would: ${text}` : text)
export const install_activation_files = async (options = {}) => {
  const files = activation_files(options.definitions ?? [], options), dir = activation_dir(options)
  if (Object.keys(files).length > 0) await mkdir(dir).catch(the_error)
  for (const [filename, text] of Object.entries(files)) {
    const path = `${dir}/${filename}`
    show(options, `write ${path}`)
    if (options.dryRun === true) continue
    if (options.verbose === true) printer_of(options)(text)
    const written = await Promise.resolve().then(() => writer_of(options)(path, text)).then(() => null, the_error)
    if (written instanceof Error) {
      error_of(options)(`dominux: could not write ${path}: ${written.message}`)
      return 1
    }
  }
  return 0
}
export const uninstall_activation_files = async (options = {}) => {
  const files = activation_files(options.definitions ?? [], options), dir = activation_dir(options), remove_file = options.remove ?? remove
  for (const filename of Object.keys(files)) {
    const path = `${dir}/${filename}`
    show(options, `remove ${path}`)
    if (options.dryRun === true) continue
    await Promise.resolve().then(() => remove_file(path)).catch(the_error)
  }
  return 0
}
