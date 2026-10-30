// dm — the dominux display-manager command: install the systemd unit, make it
// the default, restore the manager it replaced, or run the console greeter.

import { install, enable, disable, uninstall, print_status } from '../dm/manager.js'
import { run as greeter } from '../dm/greeter.js'

const VERBS = Object.freeze({
  install,
  enable,
  'make-default': enable,
  default: enable,
  disable,
  restore: disable,
  uninstall,
  status: print_status,
  greeter: (flags) => greeter([], flags),
})

const USAGE = `usage: dominux dm [verb] [flags]

verbs: install, enable, make-default, disable, restore, status, uninstall, greeter

  install      write /etc/systemd/system/dominux-dm.service (sudo)
  enable       install, disable the current manager, enable dominux-dm and
               point display-manager.service at it
  disable      stop dominux-dm and restore the manager it replaced
  restore      alias of disable
  status       show the current manager and the saved one
  greeter      run the console session picker (used by the unit)

flags: --now  --json  --dry-run

The unit runs on /dev/tty1 and hands the VT to \`su\`, which asks for the
password. There is no PAM code in dominux.`

export const run = async (argv, flags = {}) => {
  const verb = argv[0] ?? 'status'
  if (flags.help === true || verb === 'help') {
    console.log(USAGE)
    return 0
  }
  const action = VERBS[verb]
  if (action === undefined) {
    console.error(`dominux: unknown dm verb ${verb}`)
    console.error(USAGE)
    return 2
  }
  const code = await action(flags)
  return code ?? 0
}
