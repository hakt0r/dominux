import { args, exit } from 'rt:os'
import { parse } from './cli/args.js'
import { help_for } from './cli/help.js'
import { HOMEPAGE_URL, is_tty, VERSION } from './cli/paths.js'
import { the_error } from '../src/async.js'
const COMMANDS = Object.freeze({
  ui: './tui/launcher.js',
  install: './cli/install.js',
  update: './cli/update.js',
  service: './cli/service.js',
  subsystem: './cli/subsystem.js',
  session: './cli/session.js',
  mesh: './cli/mesh.js',
  seat: './cli/seat.js',
  audio: './cli/audio.js',
  bar: './cli/bar.js',
  display: './cli/display.js',
  launcher: './cli/launcher.js',
  dm: './cli/dm.js',
  greeter: './cli/greeter.js',
  bundle: './cli/bundle.js',
  doctor: './cli/doctor.js',
  verify: './cli/update.js',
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
  launcher       search applications, commands, files and ssh hosts (--print QUERY, --reindex)
  dm             install or switch the systemd display manager
  greeter        run the graphical login screen (used by the display manager)
  bundle         list or install the host packages for a session profile
  install        install dominux and its systemd user units
  update         check for, verify and install a newer release
  verify         check the installed files against the manifest
  service        install/enable/start/stop the systemd units
  subsystem      list, inspect or plan the session subsystems
  doctor         inspect the machine and the install
  version        print the version
  help [command] this text, or one command's usage

flags: --plain  --json  --yes  --force  --dry-run  --now
home:  ${HOMEPAGE_URL}
`
const load = async (path) =>
  await (path === COMMANDS.greeter ? import('./cli/greeter.js') : import(path)).catch(the_error)
const report = (module) => {
  console.error(`dominux: command module missing (${module.message})`)
  console.error('dominux: the install is incomplete; run `dominux update` or reinstall')
  return 1
}
const print_help = (verb) => {
  console.log(help_for(verb) ?? HELP)
  return 0
}
const print_version = () => {
  console.log(VERSION)
  return 0
}
const unknown_command = (verb) => {
  console.error(`dominux: unknown command ${verb}`)
  console.error(HELP)
  return 2
}
const run_module = async (verb, path, argv, flags) => {
  const module = await load(path)
  if (module instanceof Error) return report(module)
  if (verb === 'verify') return module.verify ? module.verify(argv, flags) : 2
  if (typeof module.run !== 'function') {
    console.error(`dominux: ${path} does not export run()`)
    return 2
  }
  return (await module.run(argv, flags)) ?? 0
}
const dispatch = async (verb, argv, flags) => {
  if (verb === 'help') return print_help(argv[0])
  if (verb === 'version' || flags.version === true) return print_version()
  const path = COMMANDS[verb]
  if (path === undefined) return unknown_command(verb)
  if (flags.help === true || flags.h === true || argv[0] === 'help') return print_help(verb)
  return run_module(verb, path, argv, flags)
}
export const main = async () => {
  const argv = args().slice(1)
  const { flags, positional } = parse(argv)
  const [verb, ...rest] = positional
  if (verb !== undefined) return dispatch(verb, rest, flags)
  if (flags.version === true) return dispatch('version', [], flags)
  if (flags.help === true) return dispatch('help', [], flags)
  if (await is_tty()) return dispatch('ui', [], flags)
  return dispatch('ui', [], { ...flags, plain: true })
}
const code = await main()
if (code !== 0) exit(code)
