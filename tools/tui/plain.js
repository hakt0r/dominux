// plain — the launcher summary used off a terminal.

import { DATA_DIR, HOMEPAGE_URL, VERSION } from '../cli/paths.js'

export const plain = (installed) => {
  console.log(`dominux ${VERSION} — launcher
  install    ${installed ? 'present' : 'not detected'} · ${DATA_DIR}/current
  session    idle · run \`dominux session\`
  terminal   no tty · the full-screen launcher needs a terminal

commands
  session    start the server, the window manager and the session apps
  dm         install or switch the systemd display manager
  bundle     list or install the host packages for a profile
  install    install dominux and its systemd user units
  update     check for, verify and install a newer release
  service    install/enable/start/stop the systemd units
  doctor     inspect the machine and the install
  help       full usage

home       ${HOMEPAGE_URL}`)
  return 0
}
