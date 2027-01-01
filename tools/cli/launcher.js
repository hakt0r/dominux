import { try_fast } from '../../src/launcher/fast.js'
import { the_error } from '../../src/async.js'
const SWITCHES = Object.freeze([
  { key: 'json', flag: '--json' },
  { key: 'html', flag: '--html' },
  { key: 'webkit', flag: '--webkit' },
  { key: 'daemon', flag: '--daemon' },
  { key: 'reindex', flag: '--reindex' },
  { key: 'settings', flag: '--settings' },
  { key: 'dumpConfig', flag: '--dump-config' },
  { key: 'noDesktop', flag: '--no-desktop' },
  { key: 'noPath', flag: '--no-path' },
  { key: 'noHosts', flag: '--no-hosts' },
])
const valued = (
  key,
  value,
) => (value === undefined || value === false ? [] : [`--${key}`, String(value === true ? '' : value)])
const forwards = (argv, flags) => [
  ...valued('config', flags.config),
  ...valued('print', flags.print),
  ...valued('display', flags.display),
  ...valued('socket', flags.socket),
  ...SWITCHES.filter((entry) => flags[entry.key] === true).map((entry) => entry.flag),
  ...argv,
]
const run_full = async (forwarded) => {
  const module = await import('../../src/launcher/main.js').catch(the_error)
  if (module instanceof Error) {
    console.error(`dominux launcher: ${module.message}`)
    return 1
  }
  return (await module.run(forwarded, { toggled: true })) ?? 0
}
export const run = async (argv = [], flags = {}, { fast = {}, full = run_full } = {}) => {
  const forwarded = forwards(argv, flags)
  const outcome = await try_fast(forwarded, fast)
  if (outcome !== null) return outcome
  return full(forwarded)
}
