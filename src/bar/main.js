import { env } from 'rt:io'
import { config_path, load_config, normalize_config, sample_config, scaled_geometry } from './config.js'
import { display_path, read_display } from '../display.js'
import { probe_shader } from './gpu.js'
import { create_panel } from './panel.js'
import { fallback_output } from './outputs.js'
import { close_randr, open_randr, read_randr_outputs } from './randr.js'
import { self_argv, supervise } from './supervise.js'
import { the_error } from '../async.js'
const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  return match !== null ? `/tmp/.X11-unix/X${match[1]}` : String(display ?? '').includes('/') ? String(display) : null
}
const VALUE_FLAGS = Object.freeze({
  '--display': 'display',
  '-d': 'display',
  '--socket': 'socket',
  '--output': 'output',
  '--position': 'position',
})
const STRING_FLAGS = new Set(['--output', '--position'])
const NUMBER_FLAGS = Object.freeze({
  '--parent-pid': 'parentPid',
  '--height': 'height',
  '--width': 'width',
  '--fps': 'fps',
  '--scale': 'scale',
  '--dock-width': 'dock_width',
})
const FLAG_TRUE = Object.freeze({
  '--probe': 'probe',
  '--dump-config': 'dumpConfig',
  '--dump-layout': 'dumpLayout',
  '--no-supervise': 'noSupervise',
  '--secondary': 'secondary',
})
const OPTION_TRUE = Object.freeze({ '--applets': 'applets' })
const OPTION_FALSE = Object.freeze({
  '--no-tray': 'tray',
  '--no-dock': 'dock',
  '--no-sni': 'sni',
  '--no-notify': 'notifications',
})
const parse = (argv) => {
  const options = {},
    flags = { probe: false, dumpConfig: false, dumpLayout: false, noSupervise: false, secondary: false, config: null }
  for (let index = 0; index < argv.length; index++) {
    const arg = String(argv[index]), value = argv[index + 1]
    if (FLAG_TRUE[arg] !== undefined) flags[FLAG_TRUE[arg]] = true
    else if (OPTION_TRUE[arg] !== undefined) options[OPTION_TRUE[arg]] = true
    else if (OPTION_FALSE[arg] !== undefined) options[OPTION_FALSE[arg]] = false
    else if (arg === '--config') {
      flags.config = value
      index += 1
    } else if (VALUE_FLAGS[arg] !== undefined) {
      if (!STRING_FLAGS.has(arg) || value !== undefined) {
        options[VALUE_FLAGS[arg]] = STRING_FLAGS.has(arg) ? String(value) : value
      }
      index += 1
    } else if (NUMBER_FLAGS[arg] !== undefined) {
      const parsed = Number(value)
      if (value !== undefined && Number.isFinite(parsed)) options[NUMBER_FLAGS[arg]] = parsed
      index += 1
    } else if (arg.startsWith('--tray=')) options.tray_mode = arg.slice('--tray='.length)
    else if (arg.startsWith(':')) options.display = arg
  }
  return { options, flags }
}
const resolve_socket = (options) =>
  options.socket ?? socket_of(options.display) ?? socket_of(env('DISPLAY')) ?? '/tmp/.X11-unix/X1'
const select_output = (outputs, name, root) => {
  if (name === undefined || name === null) return outputs[0] ?? root
  const found = outputs.find((output) => output.name === name)
  if (found !== undefined) return found
  console.error(`dominux bar: no output named ${name}; using ${outputs[0]?.name ?? root.name}`)
  return outputs[0] ?? root
}
export const run = async (argv = []) => {
  const { options, flags } = parse(argv)
  if (flags.probe) {
    console.log(JSON.stringify(await probe_shader()))
    return 0
  }
  if (flags.dumpConfig) {
    console.log(sample_config().trimEnd())
    return 0
  }
  const base = normalize_config(await load_config(config_path(flags.config)), options),
    { milli } = await read_display(display_path())
  const config = { ...base, ...scaled_geometry(base, milli) },
    socket = resolve_socket(options),
    applets = options.applets === true
  const parent_pid = Number(options.parentPid) || 0, primary = !flags.secondary
  const single = config.width > 0 || options.output !== undefined || flags.noSupervise || flags.dumpLayout
  const panel = (output, extra = {}) =>
    create_panel({ socket, config, output, primary, milli, applets, parent_pid, ...extra })
  const randr = await open_randr(socket)
  if (randr instanceof Error) return panel(null, { dump_layout: flags.dumpLayout })
  const outputs = await read_randr_outputs(randr).catch(the_error), root = fallback_output(randr.screen)
  if (outputs instanceof Error) {
    await close_randr(randr)
    console.error(`dominux bar: randr unavailable: ${outputs.message}`)
    return panel(null, { dump_layout: flags.dumpLayout })
  }
  if (single) {
    await close_randr(randr)
    return panel(select_output(outputs, options.output, root), { dump_layout: flags.dumpLayout })
  }
  if (outputs.length <= 1) {
    await close_randr(randr)
    return panel(outputs[0] ?? null)
  }
  const command = await self_argv()
  if (command === null) {
    console.error('dominux bar: cannot re-exec the panel command; running one panel')
    await close_randr(randr)
    return panel(outputs[0])
  }
  await close_randr(randr)
  return supervise({ socket, outputs, command })
}
