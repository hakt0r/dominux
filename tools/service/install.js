import { mkdir, remove, writeFile } from 'rt:io'
import { normalize } from '../../src/service/definition.js'
import { attempt, the_error } from '../../src/async.js'
import { OUTPUT, runner_of } from './command.js'
import { error_of, print_of, show, warn_of } from './output.js'
import { exec_line_spec, render_definition } from './render.js'
import { install_activation_files, uninstall_activation_files } from './activation.js'
import { call_systemctl, systemctl_argv, unit_dir } from './systemd.js'
let counter = 0
const DEFAULT_ROOT = '%h/.local/share/dominux/current'
const scope_of = (options) => (options.scope === 'system' ? 'system' : 'user')
const systemd_options = (options) => ({
  run: options.run,
  root: options.sys_root ?? options.root,
  uid: options.uid,
  sudo: options.sudo,
  dryRun: options.dryRun === true,
  print: print_of(options),
  on_error: options.on_error,
})
const unit_text = (lines) => lines.join('\n')
export const render_main_service = (options = {}) => {
  const root = options.root ?? DEFAULT_ROOT
  return unit_text([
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
  ])
}
export const render_update_service = (options = {}) => {
  const root = options.root ?? DEFAULT_ROOT
  return unit_text([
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
  ])
}
export const render_update_timer = () =>
  unit_text([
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
  ])
export const render_session_target = (unit_names = []) => {
  const wants = [...new Set(unit_names)].join(' ')
  const lines = ['[Unit]', 'Description=dominux session services']
  if (wants !== '') lines.push(`Wants=${wants}`)
  lines.push('')
  return unit_text(lines)
}
const unit_definition = (raw, scope) => {
  const result = normalize(raw)
  if (!result.ok) return null
  const definition = result.definition
  if (definition.kind === 'inproc' || definition.exec === null) return null
  const wanted = scope === 'system' ? definition.scope === 'system' : definition.scope !== 'system'
  return wanted ? definition : null
}
const unit_definitions = (definitions, scope) =>
  (definitions ?? []).map((raw) => unit_definition(raw, scope)).filter((definition) => definition !== null)
const render_options_of = (options, scope, template) => {
  const render_options = { ...options, template }
  delete render_options.scope
  const render_root = options.install_root ?? options.prefix ?? (scope === 'user' ? options.root : undefined)
  if (render_root !== undefined) render_options.root = render_root
  else delete render_options.root
  return render_options
}
export const subsystem_unit_files = (definitions, options = {}) => {
  const scope = scope_of(options)
  const template = options.template === true
  const render_options = render_options_of(options, scope, template)
  const files = {}
  const units = []
  for (const definition of unit_definitions(definitions, scope)) {
    const rendered = render_definition(definition, render_options)
    if (!rendered.ok) continue
    Object.assign(files, rendered.files)
    if (!template) units.push(...Object.keys(rendered.files))
  }
  if (scope === 'user' && !template) files['dominux-session.target'] = render_session_target(units)
  return { scope, files, units }
}
const unit_file_kind = (filename) =>
  filename.endsWith('.target') ? 'target' : filename.includes('.socket') ? 'socket' : 'service'
const needs_sudo = (options, scope) => {
  const root = options.sys_root ?? options.root ?? ''
  return scope === 'system' && (root === '' || root === '/') && options.uid !== 0 && options.sudo !== false
}
const install_sudo = async (options, path, text, filename) => {
  const tmp = `/tmp/dominux-unit-${Date.now()}-${counter++}.${unit_file_kind(filename)}`
  await writeFile(tmp, text)
  const result = await attempt(() => runner_of(options)(['sudo', 'install', '-m', '644', tmp, path], OUTPUT))
  await remove(tmp).catch(the_error)
  if (result instanceof Error || !result || result.success !== true) {
    error_of(options)(
      `dominux: could not install ${path}${result?.stderr ? `: ${String(result.stderr).trim()}` : ''}`,
    )
    return false
  }
  return true
}
const write_direct = async (options, scope, path, text) => {
  await mkdir(unit_dir(scope, options)).catch(the_error)
  const written = await writeFile(path, text).then(() => null, the_error)
  if (written instanceof Error) {
    error_of(options)(`dominux: could not write ${path}: ${written.message}`)
    return false
  }
  return true
}
const write_unit_file = async (options, scope, filename, text) => {
  const path = `${unit_dir(scope, options)}/${filename}`
  show(options, `write ${path}`)
  if (options.dryRun === true) {
    if (options.verbose === true) print_of(options)(text)
    return true
  }
  if (needs_sudo(options, scope)) return install_sudo(options, path, text, filename)
  return write_direct(options, scope, path, text)
}
const remove_unit_file = async (options, scope, filename) => {
  const path = `${unit_dir(scope, options)}/${filename}`
  show(options, `remove ${path}`)
  if (options.dryRun === true) return true
  if (needs_sudo(options, scope)) {
    const result = await attempt(() => runner_of(options)(['sudo', 'rm', '-f', path], OUTPUT))
    return !(result instanceof Error) && result?.success === true
  }
  await remove(path).catch(the_error)
  return true
}
const ok_of = (call) => call.then((value) => value.ok)
const dry_run_units = (options, scope, sysopts, units) => {
  print_of(options)(`would: ${systemctl_argv(scope, ['daemon-reload'], sysopts).join(' ')}`)
  if (units.length === 0) return
  print_of(options)(`would: ${systemctl_argv(scope, ['enable', ...units], sysopts).join(' ')}`)
  if (options.now === true) {
    print_of(options)(`would: ${systemctl_argv(scope, ['start', ...units], sysopts).join(' ')}`)
  }
}
const apply_units = async (options, scope, sysopts, units) => {
  if (!(await call_systemctl(scope, ['daemon-reload'], sysopts)).ok) {
    warn_of(options)(`dominux: the ${scope} systemd manager is not reachable; units were written but not enabled`)
    return 0
  }
  if (units.length > 0 && !await ok_of(call_systemctl(scope, ['enable', ...units], sysopts))) {
    error_of(options)(`dominux: systemctl enable failed for ${units.join(' ')}`)
    return 1
  }
  if (units.length > 0 && options.now === true && !await ok_of(call_systemctl(scope, ['start', ...units], sysopts))) {
    error_of(options)(`dominux: systemctl start failed for ${units.join(' ')}`)
    return 1
  }
  return 0
}
export const install_units = async (options = {}) => {
  const scope = scope_of(options)
  const prepared = subsystem_unit_files(options.definitions ?? [], options)
  for (const [filename, text] of Object.entries(prepared.files)) {
    if (!await write_unit_file(options, scope, filename, text)) return 1
  }
  if (options.activation === true && await install_activation_files(options) !== 0) return 1
  const sysopts = systemd_options(options)
  if (options.dryRun === true) {
    dry_run_units(options, scope, sysopts, prepared.units)
    return 0
  }
  return await apply_units(options, scope, sysopts, prepared.units)
}
const disable_units = async (options, scope, sysopts, units) => {
  if (units.length === 0) return
  if (options.dryRun === true) {
    print_of(options)(`would: ${systemctl_argv(scope, ['disable', '--now', ...units], sysopts).join(' ')}`)
    return
  }
  if (!await ok_of(call_systemctl(scope, ['disable', '--now', ...units], sysopts))) {
    warn_of(options)(`dominux: systemctl disable failed for ${units.join(' ')}`)
  }
}
export const uninstall_units = async (options = {}) => {
  const scope = scope_of(options)
  const prepared = subsystem_unit_files(options.definitions ?? [], { ...options, template: false })
  const sysopts = systemd_options(options)
  if (options.activation === true) await uninstall_activation_files(options)
  await disable_units(options, scope, sysopts, prepared.units)
  for (const filename of Object.keys(prepared.files)) {
    if (!await remove_unit_file(options, scope, filename)) return 1
  }
  const reload = await call_systemctl(scope, ['daemon-reload'], sysopts)
  if (!reload.ok && options.dryRun !== true) warn_of(options)(`dominux: the ${scope} systemd manager is not reachable`)
  return 0
}
export { activation_files, render_activation } from './activation.js'
