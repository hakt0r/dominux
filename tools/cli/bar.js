// bar — `dominux bar` runs the status strip as an X11 dock window. The same
// engine backs an in-process surface when the server hosts it.

import { run as run_bar } from '../../src/bar/main.js'

const FORWARDED = Object.freeze([
  ['display', '--display'], ['socket', '--socket'], ['height', '--height'], ['width', '--width'],
  ['position', '--position'], ['fps', '--fps'], ['scale', '--scale'], ['config', '--config'],
  ['dockWidth', '--dock-width'], ['output', '--output'], ['parentPid', '--parent-pid'],
])
const SWITCHES = Object.freeze([
  { key: 'software', flag: '--software' },
  { key: 'probe', flag: '--probe' },
  { key: 'dumpConfig', flag: '--dump-config' },
  { key: 'dumpLayout', flag: '--dump-layout' },
  { key: 'noSupervise', flag: '--no-supervise' },
  { key: 'applets', flag: '--applets' },
  { key: 'noTray', flag: '--no-tray' },
  { key: 'noSni', flag: '--no-sni' },
  { key: 'noNotify', flag: '--no-notify' },
])

const forwarded_flags = (flags) => [
  ...FORWARDED.filter(([key]) => flags[key] !== undefined && flags[key] !== true)
    .flatMap(([key, flag]) => [flag, String(flags[key])]),
  ...SWITCHES.filter((entry) => flags[entry.key] === true).map((entry) => entry.flag),
]

export const run = async (argv = [], flags = {}) => {
  await run_bar([...forwarded_flags(flags), ...argv])
  return 0
}
