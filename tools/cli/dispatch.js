import { HOMEPAGE_URL } from './paths.js'
import { print_version, VERSION, wants_version } from './version.js'
import { the_error } from '../../src/async.js'
export const COMMANDS = Object.freeze({
  ui: () => import('../tui/launcher.js'),
  install: () => import('./install.js'),
  update: () => import('./update.js'),
  service: () => import('./service.js'),
  subsystem: () => import('./subsystem.js'),
  session: () => import('./session.js'),
  mesh: () => import('./mesh.js'),
  seat: () => import('./seat.js'),
  audio: () => import('./audio.js'),
  bar: () => import('./bar.js'),
  display: () => import('./display.js'),
  inspect: () => import('./inspect.js'),
  overlay: () => import('./overlay.js'),
  launcher: () => import('./launcher.js'),
  dm: () => import('./dm.js'),
  greeter: () => import('./greeter.js'),
  bundle: () => import('./bundle.js'),
  doctor: () => import('./doctor.js'),
  verify: () => import('./update.js'),
  version: null,
  help: null,
})
const HELP = `dominux ${VERSION}

usage: dominux [command] [flags]

  (no command)   the launcher TUI (a plain summary off a terminal)
  session        start the server, the window manager and the session apps
  mesh           control the mesh window proxy service
  seat           read the multiseat configuration and per-seat plan
  audio          control the builtin audio server over its socket
  bar            run the shader-style status strip on the X display
  display        show or set the live UI scale
  inspect        live server, bar and tray metrics (--watch, --json)
  overlay        toggle the on-screen FPS/performance HUD
  launcher       search applications, commands, files and ssh hosts (--print QUERY, --reindex)
  dm             install or switch the systemd display manager
  greeter        run the graphical login screen (used by the display manager)
  bundle         list or install the host packages for a session profile
  install        install dominux, optionally the display manager and boot splash
  update         check for, verify and install a newer release
  verify         check the installed files against the manifest
  service        install/enable/start/stop the systemd units
  subsystem      list, inspect or plan the session subsystems
  doctor         inspect the machine and the install
  version        print the version
  help [command] this text, or one command's usage

flags: --plain  --json  --yes  --force  --dry-run  --now  --manager  --bootsplash
home:  ${HOMEPAGE_URL}
`
const report = (module) => {
  console.error(`dominux: command module missing (${module.message})`)
  console.error('dominux: the install is incomplete; run `dominux update` or reinstall')
  return 1
}
const print_help = async (verb) => {
  const module = await import('./help.js').catch(the_error)
  if (module instanceof Error) return report(module)
  console.log(module.help_for(verb) ?? HELP)
  return 0
}
const unknown_command = (verb) => {
  console.error(`dominux: unknown command ${verb}`)
  console.error(HELP)
  return 2
}
export const load = async (verb) => {
  const loader = COMMANDS[verb]
  if (typeof loader !== 'function') return null
  return await loader().catch(the_error)
}
const run_module = async (verb, argv, flags) => {
  const module = await load(verb)
  if (module === null) return unknown_command(verb)
  if (module instanceof Error) return report(module)
  if (verb === 'verify') return module.verify ? module.verify(argv, flags) : 2
  if (typeof module.run !== 'function') {
    console.error(`dominux: ${verb} does not export run()`)
    return 2
  }
  return (await module.run(argv, flags)) ?? 0
}
export const dispatch = async (verb, argv, flags) => {
  if (verb === 'help') return await print_help(argv[0])
  if (wants_version(verb, flags)) return print_version()
  if (!Object.hasOwn(COMMANDS, verb)) return unknown_command(verb)
  if (flags.help === true || flags.h === true || argv[0] === 'help') return await print_help(verb)
  return await run_module(verb, argv, flags)
}
