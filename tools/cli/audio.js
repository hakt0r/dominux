// audio — thin diagnostics/status client over the builtin audio control socket.

import { env } from 'rt:io'
import { parse as parse_args } from './args.js'
import { request_control } from '../../src/audio/control.js'
import { service_socket_path } from '../../src/tray/audio/service_env.js'

const USAGE_CODE = 2
const the_error = (error) => error
const BOOLEAN_FLAGS = new Set(['source', 'sink', 'stream', 'record', 'pause'])

const USAGE = `usage: dominux audio status|devices|default|volume|mute|profile|port|move|load-module|unload-module [flags]

  status                                  service status, stats and counts
  devices                                 list devices, profiles and active ports
  default [NAME]                          show or set the default sink/source
  volume [PERCENT]                        set volume on the default sink/source
  mute on|off                             mute or unmute the default sink/source
  profile DEVICE PROFILE                  set a card profile by index or name
  port DEVICE PORT [input|output]         select a card port
  move STREAM DEVICE [playback|record]    move a stream to a device
  load-module NAME [ARGS...]              load module-null-sink or module-null-source
  unload-module INDEX                     unload a null module
  suspend KIND ID|NAME on|off             suspend or resume a sink/source
  rescan                                  rescan devices (hotplug)

flags:
  --json            machine-readable output
  --socket PATH     control socket path override
  --source          target/source side for default, volume, mute
  --stream          target stream for volume, mute
  --name NAME       target endpoint or stream media name
  --index N         target endpoint or stream index
  --direction D     playback or record stream direction
  --pause           suspend instead of resume`

const normalize_argv = (argv) => argv.map((arg) => {
  const text = String(arg)
  if (!text.startsWith('--') || text.includes('=')) return text
  return BOOLEAN_FLAGS.has(text.slice(2)) ? `${text}=true` : text
})

const flag_on = (value) => value === true || value === 'true' || value === 1 || value === '1'
const parse = (argv) => parse_args(normalize_argv(argv))

const recover_flags = (argv, flags) => {
  const extra = []
  const fixed = { ...flags }
  for (const name of BOOLEAN_FLAGS) {
    const value = fixed[name]
    if (typeof value === 'string' && value !== 'true' && value !== 'false') {
      fixed[name] = true
      extra.push(value)
    }
  }
  if (extra.length === 0) return { argv, flags: fixed }
  const [verb = '', ...rest] = argv
  return { argv: verb === '' ? extra : [verb, ...extra, ...rest], flags: fixed }
}

export const AUDIO_USAGE = USAGE

const socket_path = (read_env, options, flags) => {
  if (typeof flags.socket === 'string' && flags.socket !== '') return flags.socket
  if (typeof options.control_path === 'string' && options.control_path !== '') return options.control_path
  return service_socket_path(read_env)
}

const request_fn = (read_env, options, flags) => {
  if (typeof options.request === 'function') return options.request
  const path = socket_path(read_env, options, flags)
  return (request) => request_control(path, request, {
    timeout_ms: options.timeout_ms,
    ...(options.client_options ?? {}),
  })
}

const call = async (request, request_function) => {
  const response = await Promise.resolve().then(() => request_function(request)).catch(the_error)
  return response instanceof Error ? response : response
}

const print_json = (out, value) => out(JSON.stringify(value))
const fail_response = (err, response) => {
  if (response instanceof Error) {
    err(`dominux: audio control unavailable: ${response.message}`)
    return 1
  }
  err(`dominux: ${response?.error ?? 'audio request failed'}`)
  return 1
}

const latency_line = (response) => {
  if (!Number.isFinite(Number(response.latency_us))) return []
  const rt = response.realtime === true ? 'fifo' : 'other'
  const mem = response.mlocked === true ? 'mlock' : 'unlocked'
  return [`latency:  ${response.latency_us} usec  rt: ${rt}  ${mem}  resampled: ${response.resampled ?? 0}`]
}

const bt_line = (response) => {
  const nodes = Array.isArray(response.bt?.nodes) ? response.bt.nodes.length : 0
  const transports = Array.isArray(response.bt?.transports) ? response.bt.transports.length : 0
  if (response.bt === null || response.bt === undefined) return []
  return [`bluetooth: policy=${response.bt.policy} nodes=${nodes} transports=${transports}`]
}

const status_lines = (response) => [
  `status:   ${response.status ?? 'unknown'}`,
  `degraded: ${response.degraded === '' ? 'no' : response.degraded}`,
  `sinks:    ${response.sinks ?? 0}  sources: ${response.sources ?? 0}  cards: ${response.cards ?? 0}  modules: ${response.modules ?? 0}`,
  `clients:  ${response.clients ?? 0}`,
  `xruns:    ${response.stats?.xruns ?? 0}  underruns: ${response.stats?.underruns ?? 0}  overflows: ${response.stats?.overflows ?? 0}`,
  ...latency_line(response),
  ...bt_line(response),
]

const status_verb = async (flags, out, err, request_function) => {
  const response = await call({ op: 'status' }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else for (const line of status_lines(response)) out(line)
  return 0
}

const device_line = (device) => {
  const profiles = Array.isArray(device.profiles) ? device.profiles.length : 0
  const active_port = (device.ports ?? []).find((port) => port.active === true)?.name ?? '-'
  return `device ${String(device.id).padEnd(4)} ${device.name}  profile=${device.profile ?? 0}/${profiles} port=${active_port}`
}

const devices_verb = async (flags, out, err, request_function) => {
  const response = await call({ op: 'devices' }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else for (const device of response.devices ?? []) out(device_line(device))
  return 0
}

const snapshot_verb = async (flags, out, err, request_function) => {
  const response = await call({ op: 'snapshot' }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) {
    print_json(out, response)
    return 0
  }
  out(`default sink:   ${response.state?.sink ?? ''}`)
  out(`default source: ${response.state?.source ?? ''}`)
  return 0
}

const target_fields = (flags) => {
  const fields = {}
  const kind = flag_on(flags.stream) ? 'stream' : flag_on(flags.source) ? 'source' : 'sink'
  fields.kind = kind
  if (typeof flags.name === 'string' && flags.name !== '') fields.name = flags.name
  if (flags.index !== undefined && flags.index !== '') fields.index = Number(flags.index)
  if (typeof flags.direction === 'string' && flags.direction !== '') fields.direction = flags.direction
  return fields
}

const parse_percent = (value) => {
  const text = String(value ?? '').trim().replace(/%$/, '')
  if (text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}

const volume_verb = async (args, flags, out, err, request_function) => {
  const percent = parse_percent(args[0])
  if (percent === null) {
    err('dominux: audio volume needs a percentage')
    return USAGE_CODE
  }
  const response = await call({ op: 'set_volume', ...target_fields(flags), percent }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(`volume ${percent}%`)
  return 0
}

const parse_toggle = (value) => {
  if (value === 'on' || value === 'true' || value === '1') return true
  if (value === 'off' || value === 'false' || value === '0') return false
  return null
}

const mute_verb = async (args, flags, out, err, request_function) => {
  const mute = parse_toggle(args[0])
  if (mute === null) {
    err('dominux: audio mute needs on or off')
    return USAGE_CODE
  }
  const response = await call({ op: 'set_mute', ...target_fields(flags), mute }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(mute ? 'muted' : 'unmuted')
  return 0
}

const default_verb = async (args, flags, out, err, request_function) => {
  if (args.length === 0) return snapshot_verb(flags, out, err, request_function)
  const response = await call({ op: 'set_default', name: args[0], source: flag_on(flags.source) }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(`default ${flag_on(flags.source) ? 'source' : 'sink'}: ${args[0]}`)
  return 0
}

const id_number = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

const profile_verb = async (args, flags, out, err, request_function) => {
  const id = id_number(args[0])
  const profile = args[1]
  if (id === null || profile === undefined) {
    err('dominux: audio profile needs DEVICE and PROFILE')
    return USAGE_CODE
  }
  const value = /^\d+$/.test(profile) ? Number(profile) : profile
  const response = await call({ op: 'set_profile', id, profile: value }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(`profile ${value} on device ${id}`)
  return 0
}

const port_verb = async (args, flags, out, err, request_function) => {
  const id = id_number(args[0])
  const port = id_number(args[1])
  if (id === null || port === null) {
    err('dominux: audio port needs DEVICE and PORT')
    return USAGE_CODE
  }
  const direction = typeof flags.direction === 'string' && flags.direction !== ''
    ? flags.direction
    : (args[2] ?? 'output')
  const response = await call({ op: 'set_port', id, direction, port }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(`port ${port} (${direction}) on device ${id}`)
  return 0
}

const move_verb = async (args, flags, out, err, request_function) => {
  const index = id_number(args[0])
  const device = args[1]
  if (index === null || typeof device !== 'string' || device === '') {
    err('dominux: audio move needs STREAM and DEVICE')
    return USAGE_CODE
  }
  const direction = args[2] ?? (flag_on(flags.record) || flag_on(flags.source) ? 'source_output' : 'playback')
  const response = await call({
    op: 'move',
    index,
    kind: direction === 'record' || direction === 'source_output' ? 'source_output' : 'sink_input',
    device,
  }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(`moved stream ${index} -> ${device}`)
  return 0
}

const module_verb = (load) => async (args, flags, out, err, request_function) => {
  const request = load
    ? { op: 'load_module', name: args[0], argument: args.slice(1).join(' ') }
    : { op: 'unload_module', index: id_number(args[0]) }
  if (load && (typeof args[0] !== 'string' || args[0] === '')) {
    err('dominux: audio load-module needs NAME')
    return USAGE_CODE
  }
  if (!load && id_number(args[0]) === null) {
    err('dominux: audio unload-module needs INDEX')
    return USAGE_CODE
  }
  const response = await call(request, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(load ? `loaded module ${response.index}` : 'unloaded module')
  return 0
}

const suspend_verb = async (args, flags, out, err, request_function) => {
  const kind = args[0] === 'source' ? 'source' : 'sink'
  const suspend = parse_toggle(args[2])
  if (suspend === null || args.length < 3) {
    err('dominux: audio suspend needs KIND ID|NAME on|off')
    return USAGE_CODE
  }
  const index = id_number(args[1])
  const request = index === null
    ? { op: 'suspend', kind, name: args[1], suspend }
    : { op: 'suspend', kind, index, suspend }
  const response = await call(request, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out(`${suspend ? 'suspended' : 'resumed'} ${kind} ${args[1]}`)
  return 0
}

const rescan_verb = async (flags, out, err, request_function) => {
  const response = await call({ op: 'rescan' }, request_function)
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else out('rescanned audio devices')
  return 0
}

export const run = async (argv = [], flags = {}, options = {}) => {
  const out = options.out ?? ((line) => console.log(line))
  const err = options.err ?? ((line) => console.error(line))
  const read_env = options.read_env ?? env
  const recovered = recover_flags(argv, flags)
  const parsed = parse(recovered.argv)
  const merged = { ...parsed.flags, ...recovered.flags }
  if (merged.help === true || merged.h === true) {
    out(USAGE)
    return 0
  }
  const request_function = request_fn(read_env, options, merged)
  const [verb = 'status', ...args] = parsed.positional
  if (verb === 'status') return status_verb(merged, out, err, request_function)
  if (verb === 'devices') return devices_verb(merged, out, err, request_function)
  if (verb === 'default') return default_verb(args, merged, out, err, request_function)
  if (verb === 'volume') return volume_verb(args, merged, out, err, request_function)
  if (verb === 'mute') return mute_verb(args, merged, out, err, request_function)
  if (verb === 'profile') return profile_verb(args, merged, out, err, request_function)
  if (verb === 'port') return port_verb(args, merged, out, err, request_function)
  if (verb === 'move') return move_verb(args, merged, out, err, request_function)
  if (verb === 'load-module') return module_verb(true)(args, merged, out, err, request_function)
  if (verb === 'unload-module') return module_verb(false)(args, merged, out, err, request_function)
  if (verb === 'suspend') return suspend_verb(args, merged, out, err, request_function)
  if (verb === 'rescan') return rescan_verb(merged, out, err, request_function)
  err(`dominux: unknown audio verb ${verb}`)
  err(USAGE)
  return USAGE_CODE
}
