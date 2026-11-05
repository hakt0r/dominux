// dm — the dominux display-manager command: install the systemd unit, make it
// the default, restore the manager it replaced, or run the greeter (graphical
// when a DRM display is available, the console picker otherwise).

import { install, enable, disable, uninstall, print_status } from '../dm/manager.js'
import { run as greeter } from '../dm/graphical.js'

const VERBS = Object.freeze({
  install,
  enable,
  'enable-now': (flags) => enable({ ...flags, now: true }),
  'make-default': enable,
  default: enable,
  disable,
  'disable-now': (flags) => disable({ ...flags, now: true }),
  restore: disable,
  'restore-now': (flags) => disable({ ...flags, now: true }),
  uninstall,
  status: print_status,
  greeter,
})

const USAGE = `usage: dominux dm [verb] [flags]

verbs: install, enable, enable-now, make-default, disable, disable-now,
       restore, restore-now, status, uninstall, greeter

  install      write /etc/systemd/system/dominux-dm.service (sudo)
  enable       install, disable the current manager, enable dominux-dm and
               point display-manager.service at it
  enable-now   same, and restart the display manager immediately
  disable      disable dominux-dm and restore the manager it replaced
  disable-now  same, stopping/starting the display managers immediately
  restore      alias of disable (restore-now for disable-now)
  status       show the current manager, the alias and the saved one
  uninstall    switch back, then remove the unit and /var/lib/dominux/dm.json
  greeter      run the display manager loop (used by the unit)

The greeter verb owns the X server: it starts it on the configured display,
runs \`dominux greeter --display :N --auth FILE\`, writes an MIT-MAGIC-COOKIE-1
authority file under /run/dominux and attaches \`dominux session --attach :N\`
as the chosen user. Logging out returns to the greeter without restarting the
server. When no DRM display or graphical greeter is available it falls back to
the console picker on the VT.

flags:
  --graphical  force the graphical loop (persisted by enable)
  --tui        force the console picker (persisted by enable)
  --display :N display for the graphical loop (default :1)
  --session N  session profile for the graphical loop (default dominux)
  --now        stop/start the display manager as part of the switch
  --json       machine-readable status
  --dry-run    print every install/ln/systemctl command
  --prefix DIR install prefix when the running wrapper is not a version root

The previous manager is recorded in /var/lib/dominux/dm.json as a resolved
unit name (for example sddm.service) and its unit path, so restore can put the
same display-manager.service symlink back. The greeter authenticates with PAM
(\`rt:auth\`, service \`dominux\`) in the graphical and the console path alike;
the session opens the PAM session in its own process.`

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
