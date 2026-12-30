import { env } from 'rt:io'
import { exe_path } from './layout.js'
import { TOOLS_ENTRY } from './paths.js'
import { inspect_base } from '../../src/inspect/paths.js'
import { overlay_start, overlay_status, overlay_stop, overlay_toggle } from '../../src/overlay/control.js'
import { run_overlay } from '../../src/overlay/overlay.js'
import { out_of, err_of } from './output.js'

const VERBS = new Set(['on', 'off', 'toggle', 'status'])
const display_of = (flags, argv) => {
  const explicit = typeof flags.display === 'string' && flags.display !== '' ? flags.display : null
  if (explicit !== null) return /^\d+$/.test(explicit) ? `:${explicit}` : explicit
  return argv.find((arg) => /^:\d+/.test(String(arg))) ?? env('DISPLAY') ?? ':1'
}
const summary = (result) => result.running
  ? `overlay on (pid ${result.pid}) display ${result.display} ${result.width}x${result.height}`
  : `overlay off${result.error ? `: ${result.error}` : ''}`
export const run = async (argv = [], flags = {}, options = {}) => {
  const out = out_of(options), err = err_of(options)
  if (flags.run === true || argv.includes('--run')) {
    return await run_overlay({
      display: display_of(flags, argv),
      base: typeof flags.dir === 'string' ? flags.dir : undefined,
    })
  }
  const verb = argv.find((arg) => !String(arg).startsWith('-')) ?? 'toggle'
  if (!VERBS.has(verb)) {
    err(`dominux: unknown overlay verb '${verb}'`)
    return 2
  }
  const display = display_of(flags, argv)
  const base = flags.dir ?? options.base ?? inspect_base(options.read_env ?? env, display)
  const action = verb === 'on' ? overlay_start : verb === 'off' ? overlay_stop : verb === 'toggle' ? overlay_toggle : null
  if (action === null) {
    const status = await overlay_status({ base })
    out(flags.json === true ? JSON.stringify(status) : summary(status))
    return 0
  }
  const exe = await exe_path()
  const command = exe.split('/').pop() === 'jsrex' ? [exe, 'run', TOOLS_ENTRY, '--'] : [exe]
  const result = await action({ base, exe, argv: command, display })
  if (flags.json === true) out(JSON.stringify(result))
  else out(summary(result))
  return result.running || verb === 'off' ? 0 : 1
}
