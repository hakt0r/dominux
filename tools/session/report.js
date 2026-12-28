import { readFile, rename, writeFile } from 'rt:io'
import { the_null } from '../../src/async.js'
import { STATE_DIR } from '../cli/paths.js'
import { WAYLAND_LIB } from '../cli/layout.js'
import { MODES, package_manager, packages_for } from '../session/components.js'
import { shell_join, summarize } from '../session/plan.js'
import { describe_status, spawn_shell } from '../session/children.js'
export const LOG = `${STATE_DIR}/dominux.log`
const command_line = (argv) => shell_join(argv)
const array_command = (unit) => (Array.isArray(unit.argv) ? command_line(unit.argv) : null)
const binary_command = (unit) => unit.exec?.builtin ? `builtin:${unit.exec.builtin}` : unit.binary ?? ''
const service_command = (unit) => unit.shell ?? array_command(unit) ?? binary_command(unit)
const print_header = ({ display, session, profile, argv, wayland, mode }) => {
  console.log(`session:  ${session} (${profile.label})`)
  console.log(`display:  :${display}${mode === 'attach' ? ' (attached)' : ''}`)
  if (mode === 'attach') console.log('server:   (reused; not started)')
  else console.log(`server:   ${command_line(argv)}`)
  if (wayland.active) console.log(`wayland:  on (WAYLAND_DISPLAY=${wayland.name})`)
  else if (wayland.requested) console.log(`wayland:  off (${WAYLAND_LIB} is missing)`)
  else console.log('wayland:  off')
}
const print_components = (resolved, binaries) => {
  const manager = package_manager(binaries)
  for (const entry of summarize(resolved)) {
    console.log(`component ${entry.id.padEnd(10)} ${entry.mode.padEnd(7)} ${entry.binary ?? ''}`.trimEnd())
    if (entry.mode === MODES.MISSING) {
      console.log(`  install  ${packages_for(entry.id, manager).join(' ') || '(no package mapping)'}`)
    }
  }
}
const print_services = (plan) => {
  if (plan === undefined || plan.ok !== true) return
  for (const name of plan.order) {
    const unit = plan.units[name]
    console.log(
      `service  ${name.padEnd(12)} ${String(unit.mode ?? '').padEnd(7)} ${String(unit.manager ?? '').padEnd(9)} ${
        service_command(unit)
      }`.trimEnd(),
    )
  }
}
const print_commands = ({ theme, wm, bar, apps, log }) => {
  for (const command of theme) console.log(`theme:    ${command.id}: ${command_line(command.argv)}`)
  if (wm !== null) console.log(`wm:       ${wm}`)
  if (bar !== null) console.log(`bar:      ${command_line(bar)}`)
  for (const app of apps) console.log(`app:      ${app}`)
  console.log(`log:      ${log}`)
}
export const print_plan = (prepared) => {
  print_header(prepared)
  print_components(prepared.resolved, prepared.binaries)
  print_services(prepared.services?.plan)
  print_commands(prepared)
}
const report_theme = (command) => (status) => {
  if (status?.success === true) return null
  console.error(`dominux: theme ${command.id} exited (${describe_status(status)})`)
  return null
}
export const start_theme = async (commands, env) => {
  for (const command of commands) {
    const child = spawn_shell(command_line(command.argv), env)
    const observed = child.status.then(report_theme(command), report_theme(command))
    if (command.id === 'xresources') await observed
  }
}
export const rotate_log = async () => {
  await rename(LOG, `${LOG}.1`).catch(the_null)
  await writeFile(LOG, '')
}
export const tail = async (lines = 20) => {
  const text = await readFile(LOG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return '(no log)'
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
