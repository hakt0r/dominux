import { attempt } from '../../src/async.js'
import { prepare_deps } from './subsystem/deps.js'
import { list_verb, plan_verb, status_verb } from './subsystem/view.js'
import { doctor_verb, enable_disable_verb, install_verb, mutate_verb, uninstall_verb } from './subsystem/control.js'
import { log_verb } from './subsystem/log.js'
export { list_rows, plan_entries, status_entries } from './subsystem/state.js'
const VERBS = Object.freeze({
  list: (names, flags, deps) => list_verb(flags, deps),
  status: (names, flags, deps) => status_verb(names, flags, deps),
  plan: (names, flags, deps) => plan_verb(flags, deps),
  start: (names, flags, deps) => mutate_verb('start', names, flags, deps),
  stop: (names, flags, deps) => mutate_verb('stop', names, flags, deps),
  restart: (names, flags, deps) => mutate_verb('restart', names, flags, deps),
  log: (names, flags, deps) => log_verb(names, flags, deps),
  enable: (names, flags, deps) => enable_disable_verb('enable', names, flags, deps),
  disable: (names, flags, deps) => enable_disable_verb('disable', names, flags, deps),
  install: (names, flags, deps) => install_verb(flags, deps),
  uninstall: (names, flags, deps) => uninstall_verb(flags, deps),
  doctor: (names, flags, deps) => doctor_verb(flags, deps),
})
const USAGE =
  'usage: dominux subsystem [list|status|plan|start|stop|restart|log|enable|disable|install|uninstall|doctor] [--json]'
export const run = async (argv = [], flags = {}, deps = {}) => {
  const positional = argv.filter((arg) => !String(arg).startsWith('-'))
  const [verb = 'list', ...names] = positional
  const action = VERBS[verb]
  if (action === undefined) {
    console.error(`dominux: unknown subsystem verb ${verb}`)
    console.error(USAGE)
    return 2
  }
  const prepared = await attempt(() => prepare_deps(deps, flags))
  if (prepared instanceof Error) {
    console.error(`dominux: ${prepared.message}`)
    return 1
  }
  return action(names, flags, prepared)
}
