import { mkdir, writeFile, remove } from 'rt:io'
import { run as default_run } from '../cli/exec.js'
import { normalize } from '../../src/service/definition.js'
import { render_definition, exec_line_spec } from './render.js'
import { install_activation_files, uninstall_activation_files } from './activation.js'
import { unit_dir, call_systemctl, systemctl_argv } from './systemd.js'

const the_error = (error) => error
let counter = 0

const output_options = { stdout: { encoding: 'utf8' }, stderr: { encoding: 'utf8' } }
const scope_of = (options) => (options.scope === 'system' ? 'system' : 'user')
const runner_of = (options) => options.run ?? default_run
const print_of = (options) => options.print ?? console.log
const warn_of = (options) => options.warn ?? console.warn
const error_of = (options) => options.error ?? console.error
const show = (options, text) => print_of(options)(options.dryRun === true ? `would: ${text}` : text)

const systemd_options = (options) => ({
  run: options.run,
  root: options.sys_root ?? options.root,
  uid: options.uid,
  sudo: options.sudo,
  dryRun: options.dryRun === true,
  print: print_of(options),
  on_error: options.on_error,
})

const DEFAULT_ROOT = '%h/.local/share/dominux/current'

export const render_main_service = (options = {}) => {
  const root = options.root ?? DEFAULT_ROOT
  const lines = [
    '[Unit]',
    'Description=dominux Vulkan X11 session',
    'Wants=dominux-session.target',
    '',
    '[Service]',
    'Type=notify',
    `ExecStart=${exec_line_spec([`${root}/bin/dominux`, 'session', '--service'])}`,
    'Restart=on-failure',
    'RestartSec=6s',
    'TimeoutStopSec=10s',
    'EnvironmentFile=-%h/.config/dominux/env',
    `Environment="DOMINUX_ROOT=${root}"`,
    'Environment="DOMINUX_MANAGED_BY=systemd"',
    'Delegate=yes',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ]
  return lines.join('\n')
}

export const render_update_service = (options = {}) => {
  const root = options.root ?? DEFAULT_ROOT
  const lines = [
    '[Unit]',
    'Description=dominux release update',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=oneshot',
    `Environment="DOMINUX_ROOT=${root}"`,
    `ExecStart=${exec_line_spec([`${root}/bin/dominux`, 'update'])}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ]
  return lines.join('\n')
}

export const render_update_timer = () => [
  '[Unit]',
  'Description=dominux daily update check',
  '',
  '[Timer]',
  'OnCalendar=daily',
  'Persistent=true',
  'RandomizedDelaySec=6h',
  'Unit=dominux-update.service',
  '',
  '[Install]',
  'WantedBy=timers.target',
  '',
].join('\n')

export const render_session_target = (unit_names = []) => {
  const wants = [...new Set(unit_names)].join(' ')
  const lines = ['[Unit]', 'Description=dominux session services']
  if (wants !== '') lines.push(`Wants=${wants}`)
  lines.push('')
  return lines.join('\n')
}

export const session_unit_files = (options = {}) => {
  const root = options.root ?? DEFAULT_ROOT
  return {
    'dominux.service': render_main_service({ root }),
    'dominux-update.service': render_update_service({ root }),
    'dominux-update.timer': render_update_timer(),
  }
}

const unit_definitions = (definitions, scope) =>
  (definitions ?? []).map((raw) => normalize(raw)).filter((result) => {
    if (!result.ok) return false
    const definition = result.definition
    if (definition.kind === 'inproc' || definition.exec === null) return false
    return scope === 'system' ? definition.scope === 'system' : definition.scope !== 'system'
  }).map((result) => result.definition)

export const subsystem_unit_files = (definitions, options = {}) => {
  const scope = scope_of(options)
  const template = options.template === true
  const render_root = options.install_root ?? options.prefix ?? (scope === 'user' ? options.root : undefined)
  const render_options = { ...options, template }
  delete render_options.scope
  if (render_root !== undefined) render_options.root = render_root
  else delete render_options.root
  const files = {}
  const units = []
  for (const definition of unit_definitions(definitions, scope)) {
    const rendered = render_definition(definition, render_options)
    if (!rendered.ok) continue
    Object.assign(files, rendered.files)
    if (!template) units.push(...Object.keys(rendered.files))
  }
  if (scope === 'user' && !template) {
    files['dominux-session.target'] = render_session_target(units)
  }
  return { scope, files, units }
}

const unit_file_kind = (filename) => filename.endsWith('.target') ? 'target' : filename.includes('.socket') ? 'socket' : 'service'

const write_unit_file = async (options, scope, filename, text) => {
  const path = `${unit_dir(scope, options)}/${filename}`
  show(options, `write ${path}`)
  if (options.dryRun === true) {
    if (options.verbose === true) print_of(options)(text)
    return true
  }
  const root = options.sys_root ?? options.root ?? ''
  const use_sudo = scope === 'system' && (root === '' || root === '/') && options.uid !== 0 && options.sudo !== false
  if (use_sudo) {
    const tmp = `/tmp/dominux-unit-${Date.now()}-${counter++}.${unit_file_kind(filename)}`
    await writeFile(tmp, text)
    const result = await Promise.resolve()
      .then(() => runner_of(options)(['sudo', 'install', '-m', '644', tmp, path], output_options))
      .catch(the_error)
    await remove(tmp).catch(the_error)
    if (result instanceof Error || !result || result.success !== true) {
      error_of(options)(`dominux: could not install ${path}${result?.stderr ? `: ${String(result.stderr).trim()}` : ''}`)
      return false
    }
    return true
  }
  await mkdir(unit_dir(scope, options)).catch(the_error)
  const written = await writeFile(path, text).then(() => null, the_error)
  if (written instanceof Error) {
    error_of(options)(`dominux: could not write ${path}: ${written.message}`)
    return false
  }
  return true
}

const remove_unit_file = async (options, scope, filename) => {
  const path = `${unit_dir(scope, options)}/${filename}`
  show(options, `remove ${path}`)
  if (options.dryRun === true) return true
  const root = options.sys_root ?? options.root ?? ''
  const use_sudo = scope === 'system' && (root === '' || root === '/') && options.uid !== 0 && options.sudo !== false
  if (use_sudo) {
    const result = await Promise.resolve()
      .then(() => runner_of(options)(['sudo', 'rm', '-f', path], output_options))
      .catch(the_error)
    return !(result instanceof Error) && result?.success === true
  }
  await remove(path).catch(the_error)
  return true
}

export const install_units = async (options = {}) => {
  const scope = scope_of(options)
  const prepared = subsystem_unit_files(options.definitions ?? [], options)
  const files = prepared.files
  for (const [filename, text] of Object.entries(files)) {
    if (!await write_unit_file(options, scope, filename, text)) return 1
  }
  if (options.activation === true) {
    const activated = await install_activation_files(options)
    if (activated !== 0) return 1
  }
  const sysopts = systemd_options(options)
  const units = prepared.units
  if (options.dryRun === true) {
    print_of(options)(`would: ${systemctl_argv(scope, ['daemon-reload'], sysopts).join(' ')}`)
    if (units.length > 0) {
      print_of(options)(`would: ${systemctl_argv(scope, ['enable', ...units], sysopts).join(' ')}`)
      if (options.now === true) {
        print_of(options)(`would: ${systemctl_argv(scope, ['start', ...units], sysopts).join(' ')}`)
      }
    }
    return 0
  }
  const reload = await call_systemctl(scope, ['daemon-reload'], sysopts)
  if (!reload.ok) {
    warn_of(options)(`dominux: the ${scope} systemd manager is not reachable; units were written but not enabled`)
    return 0
  }
  if (units.length > 0 && !await call_systemctl(scope, ['enable', ...units], sysopts).then((value) => value.ok)) {
    error_of(options)(`dominux: systemctl enable failed for ${units.join(' ')}`)
    return 1
  }
  if (units.length > 0 && options.now === true) {
    if (!await call_systemctl(scope, ['start', ...units], sysopts).then((value) => value.ok)) {
      error_of(options)(`dominux: systemctl start failed for ${units.join(' ')}`)
      return 1
    }
  }
  return 0
}

export const install = install_units
export const render_subsystem_units = subsystem_unit_files
export {
  render_activation,
  render_dbus_activation,
  activation_files,
  dbus_activation_files,
  install_activation_files,
  uninstall_activation_files,
  activation_dir,
} from './activation.js'

export const uninstall_units = async (options = {}) => {
  const scope = scope_of(options)
  const prepared = subsystem_unit_files(options.definitions ?? [], { ...options, template: false })
  const sysopts = systemd_options(options)
  const units = prepared.units
  if (options.activation === true) await uninstall_activation_files(options)
  if (units.length > 0) {
    if (options.dryRun === true) {
      const argv = systemctl_argv(scope, ['disable', '--now', ...units], sysopts)
      print_of(options)(`would: ${argv.join(' ')}`)
    } else {
      const disabled = await call_systemctl(scope, ['disable', '--now', ...units], sysopts)
      if (!disabled.ok) warn_of(options)(`dominux: systemctl disable failed for ${units.join(' ')}`)
    }
  }
  for (const filename of Object.keys(prepared.files)) {
    if (!await remove_unit_file(options, scope, filename)) return 1
  }
  const reload = await call_systemctl(scope, ['daemon-reload'], sysopts)
  if (!reload.ok && options.dryRun !== true) {
    warn_of(options)(`dominux: the ${scope} systemd manager is not reachable`)
  }
  return 0
}

export const uninstall = uninstall_units
