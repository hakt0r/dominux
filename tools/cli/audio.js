import { env } from 'rt:io'
import { parse as parse_args } from './args.js'
import { request_control } from '../../src/audio/control.js'
import { service_socket_path } from '../../src/tray/audio/service_env.js'
import { attempt } from '../../src/async.js'
import { err_of, out_of } from './output.js'
const USAGE_CODE = 2, BOOLEAN_FLAGS = new Set(['source', 'sink', 'stream', 'record', 'pause'])
const USAGE =
  `usage: dominux audio status|devices|default|volume|mute|profile|port|move|load-module|unload-module [flags]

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
export const AUDIO_USAGE = USAGE
const normalize_argv = (argv) =>
  argv.map((arg) => {
    const text = String(arg)
    if (!text.startsWith('--') || text.includes('=')) return text
    return BOOLEAN_FLAGS.has(text.slice(2)) ? `${text}=true` : text
  })
const flag_on = (value) => value === true || value === 'true' || value === 1 || value === '1'
const recover_flags = (argv, flags) => {
  const extra = [], fixed = { ...flags }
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
const socket_path = (read_env, options, flags) => {
  if (typeof flags.socket === 'string' && flags.socket !== '') return flags.socket
  if (typeof options.control_path === 'string' && options.control_path !== '') return options.control_path
  return service_socket_path(read_env)
}
const request_fn = (read_env, options, flags) => {
  if (typeof options.request === 'function') return options.request
  const path = socket_path(read_env, options, flags)
  return (request) =>
    request_control(path, request, { timeout_ms: options.timeout_ms, ...(options.client_options ?? {}) })
}
const fail_response = (err, response) => {
  err(
    response instanceof Error
      ? `dominux: audio control unavailable: ${response.message}`
      : `dominux: ${response?.error ?? 'audio request failed'}`,
  )
  return 1
}
const print_json = (out, value) => out(JSON.stringify(value))
const respond = async (request, flags, out, err, request_function, render = () => {}) => {
  const response = await attempt(() => request_function(request))
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else render(response)
  return 0
}
const latency_line = (response) => {
  if (!Number.isFinite(Number(response.latency_us))) return []
  const rt = response.realtime === true ? 'fifo' : 'other', mem = response.mlocked === true ? 'mlock' : 'unlocked'
  return [`latency:  ${response.latency_us} usec  rt: ${rt}  ${mem}  resampled: ${response.resampled ?? 0}`]
}
const bt_line = (response) => {
  if (response.bt === null || response.bt === undefined) return []
  const nodes = Array.isArray(response.bt.nodes) ? response.bt.nodes.length : 0
  const transports = Array.isArray(response.bt.transports) ? response.bt.transports.length : 0
  return [`bluetooth: policy=${response.bt.policy} nodes=${nodes} transports=${transports}`]
}
const status_lines = (
  response,
) => [
  `status:   ${response.status ?? 'unknown'}`,
  `degraded: ${response.degraded === '' ? 'no' : response.degraded}`,
  `sinks:    ${response.sinks ?? 0}  sources: ${response.sources ?? 0}  cards: ${response.cards ?? 0}  modules: ${
    response.modules ?? 0
  }`,
  `clients:  ${response.clients ?? 0}`,
  `xruns:    ${response.stats?.xruns ?? 0}  underruns: ${response.stats?.underruns ?? 0}  overflows: ${
    response.stats?.overflows ?? 0
  }`,
  ...latency_line(response),
  ...bt_line(response),
]
const device_line = (device) => {
  const profiles = Array.isArray(device.profiles) ? device.profiles.length : 0
  const active_port = (device.ports ?? []).find((port) => port.active === true)?.name ?? '-'
  return `device ${String(device.id).padEnd(4)} ${device.name}  profile=${
    device.profile ?? 0
  }/${profiles} port=${active_port}`
}
const target_fields = (flags) => ({
  kind: flag_on(flags.stream) ? 'stream' : flag_on(flags.source) ? 'source' : 'sink',
  ...(typeof flags.name === 'string' && flags.name !== '' ? { name: flags.name } : {}),
  ...(flags.index !== undefined && flags.index !== '' ? { index: Number(flags.index) } : {}),
  ...(typeof flags.direction === 'string' && flags.direction !== '' ? { direction: flags.direction } : {}),
})
const parse_percent = (value) => {
  const text = String(value ?? '').trim().replace(/%$/, '')
  if (text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : null
}
const parse_toggle = (value) => {
  if (value === 'on' || value === 'true' || value === '1') return true
  if (value === 'off' || value === 'false' || value === '0') return false
  return null
}
const id_number = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}
const status_verb = (flags, out, err, request) =>
  respond({ op: 'status' }, flags, out, err, request, (response) => {
    for (const line of status_lines(response)) out(line)
  })
const devices_verb = (flags, out, err, request) =>
  respond({ op: 'devices' }, flags, out, err, request, (response) => {
    for (const device of response.devices ?? []) out(device_line(device))
  })
const snapshot_verb = (flags, out, err, request) =>
  respond({ op: 'snapshot' }, flags, out, err, request, (response) => {
    out(`default sink:   ${response.state?.sink ?? ''}`)
    out(`default source: ${response.state?.source ?? ''}`)
  })
const volume_verb = (args, flags, out, err, request) => {
  const percent = parse_percent(args[0])
  if (percent === null) {
    err('dominux: audio volume needs a percentage')
    return USAGE_CODE
  }
  return respond(
    { op: 'set_volume', ...target_fields(flags), percent },
    flags,
    out,
    err,
    request,
    () => out(`volume ${percent}%`),
  )
}
const mute_verb = (args, flags, out, err, request) => {
  const mute = parse_toggle(args[0])
  if (mute === null) {
    err('dominux: audio mute needs on or off')
    return USAGE_CODE
  }
  return respond(
    { op: 'set_mute', ...target_fields(flags), mute },
    flags,
    out,
    err,
    request,
    () => out(mute ? 'muted' : 'unmuted'),
  )
}
const default_verb = (args, flags, out, err, request) => {
  if (args.length === 0) return snapshot_verb(flags, out, err, request)
  return respond(
    { op: 'set_default', name: args[0], source: flag_on(flags.source) },
    flags,
    out,
    err,
    request,
    () => out(`default ${flag_on(flags.source) ? 'source' : 'sink'}: ${args[0]}`),
  )
}
const profile_verb = (args, flags, out, err, request) => {
  const id = id_number(args[0])
  if (id === null || args[1] === undefined) {
    err('dominux: audio profile needs DEVICE and PROFILE')
    return USAGE_CODE
  }
  const value = /^\d+$/.test(args[1]) ? Number(args[1]) : args[1]
  return respond(
    { op: 'set_profile', id, profile: value },
    flags,
    out,
    err,
    request,
    () => out(`profile ${value} on device ${id}`),
  )
}
const port_verb = (args, flags, out, err, request) => {
  const id = id_number(args[0]), port = id_number(args[1])
  if (id === null || port === null) {
    err('dominux: audio port needs DEVICE and PORT')
    return USAGE_CODE
  }
  const direction = typeof flags.direction === 'string' && flags.direction !== ''
    ? flags.direction
    : (args[2] ?? 'output')
  return respond(
    { op: 'set_port', id, direction, port },
    flags,
    out,
    err,
    request,
    () => out(`port ${port} (${direction}) on device ${id}`),
  )
}
const move_verb = (args, flags, out, err, request) => {
  const index = id_number(args[0]), device = args[1]
  if (index === null || typeof device !== 'string' || device === '') {
    err('dominux: audio move needs STREAM and DEVICE')
    return USAGE_CODE
  }
  const direction = args[2] ?? (flag_on(flags.record) || flag_on(flags.source) ? 'source_output' : 'playback')
  return respond(
    {
      op: 'move',
      index,
      kind: direction === 'record' || direction === 'source_output' ? 'source_output' : 'sink_input',
      device,
    },
    flags,
    out,
    err,
    request,
    () => out(`moved stream ${index} -> ${device}`),
  )
}
const module_verb = (load) => (args, flags, out, err, request) => {
  if (load && (typeof args[0] !== 'string' || args[0] === '')) {
    err('dominux: audio load-module needs NAME')
    return USAGE_CODE
  }
  if (!load && id_number(args[0]) === null) {
    err('dominux: audio unload-module needs INDEX')
    return USAGE_CODE
  }
  const payload = load
    ? { op: 'load_module', name: args[0], argument: args.slice(1).join(' ') }
    : { op: 'unload_module', index: id_number(args[0]) }
  return respond(
    payload,
    flags,
    out,
    err,
    request,
    (response) => out(load ? `loaded module ${response.index}` : 'unloaded module'),
  )
}
const suspend_verb = (args, flags, out, err, request) => {
  const kind = args[0] === 'source' ? 'source' : 'sink', suspend = parse_toggle(args[2])
  if (suspend === null || args.length < 3) {
    err('dominux: audio suspend needs KIND ID|NAME on|off')
    return USAGE_CODE
  }
  const index = id_number(args[1])
  const payload = index === null
    ? { op: 'suspend', kind, name: args[1], suspend }
    : { op: 'suspend', kind, index, suspend }
  return respond(
    payload,
    flags,
    out,
    err,
    request,
    () => out(`${suspend ? 'suspended' : 'resumed'} ${kind} ${args[1]}`),
  )
}
const rescan_verb = (flags, out, err, request) =>
  respond({ op: 'rescan' }, flags, out, err, request, () => out('rescanned audio devices'))
const VERBS = {
  status: (args, flags, out, err, request) => status_verb(flags, out, err, request),
  devices: (args, flags, out, err, request) => devices_verb(flags, out, err, request),
  default: default_verb,
  volume: volume_verb,
  mute: mute_verb,
  profile: profile_verb,
  port: port_verb,
  move: move_verb,
  'load-module': module_verb(true),
  'unload-module': module_verb(false),
  suspend: suspend_verb,
  rescan: (args, flags, out, err, request) => rescan_verb(flags, out, err, request),
}
export const run = async (argv = [], flags = {}, options = {}) => {
  const out = out_of(options), err = err_of(options), read_env = options.read_env ?? env
  const recovered = recover_flags(argv, flags)
  const parsed = parse_args(normalize_argv(recovered.argv))
  const merged = { ...parsed.flags, ...recovered.flags }
  if (merged.help === true || merged.h === true) {
    out(USAGE)
    return 0
  }
  const request_function = request_fn(read_env, options, merged)
  const [verb = 'status', ...args] = parsed.positional
  const action = VERBS[verb]
  if (action !== undefined) return action(args, merged, out, err, request_function)
  err(`dominux: unknown audio verb ${verb}`)
  err(USAGE)
  return USAGE_CODE
}
