// launcher — `dominux launcher` runs the desktop launcher. The same module
// backs the session's $mod+d binding.

import { run as run_launcher } from '../../src/launcher/main.js'

const SWITCHES = Object.freeze([
  { key: 'json', flag: '--json' },
  { key: 'html', flag: '--html' },
  { key: 'webkit', flag: '--webkit' },
  { key: 'daemon', flag: '--daemon' },
  { key: 'reindex', flag: '--reindex' },
  { key: 'dumpConfig', flag: '--dump-config' },
  { key: 'noDesktop', flag: '--no-desktop' },
  { key: 'noPath', flag: '--no-path' },
  { key: 'noHosts', flag: '--no-hosts' },
])

const valued = (key, value) => (value === undefined || value === false ? [] : [`--${key}`, String(value === true ? '' : value)])

export const run = async (argv = [], flags = {}) => {
  const forwarded = [
    ...valued('config', flags.config),
    ...valued('print', flags.print),
    ...valued('display', flags.display),
    ...valued('socket', flags.socket),
    ...SWITCHES.filter((entry) => flags[entry.key] === true).map((entry) => entry.flag),
    ...argv,
  ]
  return (await run_launcher(forwarded)) ?? 0
}
