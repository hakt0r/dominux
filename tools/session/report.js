import { readFile, writeFile, rename } from 'rt:io'
import { STATE_DIR } from '../cli/paths.js'
import { WAYLAND_LIB } from '../cli/layout.js'
import { MODES, package_manager, packages_for } from '../session/components.js'
import { shell_join, summarize } from '../session/plan.js'
import { spawn_shell, describe_status } from '../session/children.js'

export const LOG = `${STATE_DIR}/dominux.log`
const the_null = () => null

const command_line = (argv) => shell_join(argv)
const service_command = (unit) =>
  unit.shell ?? (Array.isArray(unit.argv) ? command_line(unit.argv) : unit.exec?.builtin ? `builtin:${unit.exec.builtin}` : unit.binary ?? '')

export const print_plan = ({ display, session, profile, resolved, argv, wm, bar, apps, theme, log, binaries, wayland, mode, services }) => {
  console.log(`session:  ${session} (${profile.label})`)
  console.log(`display:  :${display}${mode === 'attach' ? ' (attached)' : ''}`)
  if (mode === 'attach') console.log('server:   (reused; not started)')
  else console.log(`server:   ${command_line(argv)}`)
  if (wayland.active) console.log(`wayland:  on (WAYLAND_DISPLAY=${wayland.name})`)
  else if (wayland.requested) console.log(`wayland:  off (${WAYLAND_LIB} is missing)`)
  else console.log('wayland:  off')
  const manager = package_manager(binaries)
  for (const entry of summarize(resolved)) {
    console.log(`component ${entry.id.padEnd(10)} ${entry.mode.padEnd(7)} ${entry.binary ?? ''}`.trimEnd())
    if (entry.mode === MODES.MISSING) console.log(`  install  ${packages_for(entry.id, manager).join(' ') || '(no package mapping)'}`)
  }
  const plan = services?.plan
  if (plan !== undefined && plan.ok === true) {
    for (const name of plan.order) {
      const unit = plan.units[name]
      console.log(`service  ${name.padEnd(12)} ${String(unit.mode ?? '').padEnd(7)} ${String(unit.manager ?? '').padEnd(9)} ${service_command(unit)}`.trimEnd())
    }
  }
  for (const command of theme) console.log(`theme:    ${command.id}: ${command_line(command.argv)}`)
  if (wm !== null) console.log(`wm:       ${wm}`)
  if (bar !== null) console.log(`bar:      ${command_line(bar)}`)
  for (const app of apps) console.log(`app:      ${app}`)
  console.log(`log:      ${log}`)
}

// A theme command that fails is otherwise invisible: the desktop simply comes up
// without the wallpaper or the terminal palette and no one knows why.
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

// A crash or a stalled session ends in a service restart, and the previous log
// is the only record of why: keep it as dominux.log.1 instead of truncating.
export const rotate_log = async () => {
  await rename(LOG, `${LOG}.1`).catch(the_null)
  await writeFile(LOG, '')
}

export const tail = async (lines = 20) => {
  const text = await readFile(LOG, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return '(no log)'
  return text.trimEnd().split('\n').slice(-lines).join('\n')
}
