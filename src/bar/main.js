// bar — the status strip process. Multi-output sessions run a supervisor that
// keeps one panel per RANDR output; a single output (or an explicitly pinned
// --output/--width/--no-supervise run) creates the panel in this process.

import { env } from 'rt:io'
import {
  config_path, load_config, normalize_config, sample_config, scaled_geometry,
} from './config.js'
import { display_path, read_display } from '../display.js'
import { probe_shader } from './gpu.js'
import { create_panel } from './panel.js'
import { fallback_output } from './outputs.js'
import { close_randr, open_randr, read_randr_outputs } from './randr.js'
import { self_argv, supervise } from './supervise.js'

const the_error = (error) => error

const socket_of = (display) => {
  const match = /^:(\d+)/.exec(String(display ?? ''))
  if (match !== null) return `/tmp/.X11-unix/X${match[1]}`
  return String(display ?? '').includes('/') ? String(display) : null
}

const parse = (argv) => {
  const options = {}
  const flags = { probe: false, dumpConfig: false, dumpLayout: false, noSupervise: false, secondary: false, config: null }
  const put = (key, value) => {
    if (value === undefined) return
    const parsed = Number(value)
    if (Number.isFinite(parsed)) options[key] = parsed
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = String(argv[index])
    const value = argv[index + 1]
    if (arg === '--probe') flags.probe = true
    else if (arg === '--dump-config') flags.dumpConfig = true
    else if (arg === '--dump-layout') flags.dumpLayout = true
    else if (arg === '--no-supervise') flags.noSupervise = true
    else if (arg === '--secondary') flags.secondary = true
    else if (arg === '--config') { flags.config = value; index += 1 }
    else if (arg === '--display' || arg === '-d') { options.display = value; index += 1 }
    else if (arg === '--socket') { options.socket = value; index += 1 }
    else if (arg === '--output') { if (value !== undefined) options.output = String(value); index += 1 }
    else if (arg === '--parent-pid') { put('parentPid', value); index += 1 }
    else if (arg === '--height') { put('height', value); index += 1 }
    else if (arg === '--width') { put('width', value); index += 1 }
    else if (arg === '--fps') { put('fps', value); index += 1 }
    else if (arg === '--scale') { put('scale', value); index += 1 }
    else if (arg === '--position') { if (value !== undefined) options.position = value; index += 1 }
    else if (arg === '--dock-width') { put('dock_width', value); index += 1 }
    else if (arg === '--applets') options.applets = true
    else if (arg === '--no-tray') options.tray = false
    else if (arg === '--no-dock') options.dock = false
    else if (arg === '--no-sni') options.sni = false
    else if (arg === '--no-notify') options.notifications = false
    else if (arg.startsWith('--tray=')) options.tray_mode = arg.slice('--tray='.length)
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

const run_panel = ({ socket, config, output, milli, applets, parent_pid = 0, dump_layout = false, primary = true }) =>
  create_panel({
    socket,
    config,
    output,
    primary,
    milli,
    applets,
    parent_pid,
    dump_layout,
  })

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
  const file = await load_config(config_path(flags.config))
  const base = normalize_config(file, options)
  // The display scale multiplies whatever height and dock width the file or CLI already chose.
  const { milli } = await read_display(display_path())
  const config = { ...base, ...scaled_geometry(base, milli) }
  const socket = resolve_socket(options)
  const applets = options.applets === true
  const parent_pid = Number(options.parentPid) || 0
  const primary = !flags.secondary
  const single = config.width > 0 || options.output !== undefined || flags.noSupervise || flags.dumpLayout
  const randr = await open_randr(socket)
  if (randr instanceof Error) {
    return run_panel({ socket, config, output: null, milli, applets, parent_pid, dump_layout: flags.dumpLayout, primary })
  }
  const outputs = await read_randr_outputs(randr).catch(the_error)
  const root = fallback_output(randr.screen)
  if (outputs instanceof Error) {
    await close_randr(randr)
    console.error(`dominux bar: randr unavailable: ${outputs.message}`)
    return run_panel({ socket, config, output: null, milli, applets, parent_pid, dump_layout: flags.dumpLayout, primary })
  }
  if (single) {
    await close_randr(randr)
    const output = select_output(outputs, options.output, root)
    return run_panel({ socket, config, output, milli, applets, parent_pid, dump_layout: flags.dumpLayout, primary })
  }
  if (outputs.length <= 1) {
    await close_randr(randr)
    return run_panel({ socket, config, output: outputs[0] ?? null, milli, applets, parent_pid, primary })
  }
  const command = await self_argv()
  if (command === null) {
    console.error('dominux bar: cannot re-exec the panel command; running one panel')
    await close_randr(randr)
    return run_panel({ socket, config, output: outputs[0], milli, applets, parent_pid, primary })
  }
  await close_randr(randr)
  return supervise({ socket, outputs, command })
}
