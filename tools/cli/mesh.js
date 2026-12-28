import { env } from 'rt:io'
import { parse } from './args.js'
import { RUNTIME_DIR } from './paths.js'
import { load_config, mesh_config_path, save_config } from '../../src/mesh/config.js'
import {
  AUTH_MODES,
  format_host_port,
  mesh_bind_policy,
  MESH_DEFAULT_BIND_HOST,
  parse_host_port,
  validate_bind_host,
} from '../../src/mesh/bind.js'
import { control_path, control_request } from '../../src/mesh/control.js'
import { attempt, the_error } from '../../src/async.js'
import { err_of, out_of } from './output.js'
const USAGE_CODE = 2
const USAGE = `usage: dominux mesh status|list|share|open|move|unshare|service [flags]

  status                       service, listener and peer summary
  list                         local windows, shares, peers and open views
  share WINDOW [--peers A,B]   make a local window available to peers
  unshare WINDOW               stop accepting new subscribers
  open WINDOW --peer NAME      create a proxy view from a peer
  move WINDOW --to NAME        retarget an open view to another peer
  service [status|init|show]   inspect or initialize mesh.json

flags:
  --json           machine-readable output
  --socket PATH    control socket path
  --config PATH    mesh config path (default ~/.config/dominux/mesh.json)
  --peer NAME      peer for open
  --peers A,B      peers for share (default: all configured peers)
  --to NAME        target peer for move
  --id NAME        host id for service init
  --listen ADDR    listen address for service init (default 127.0.0.1:7444)
  --bind HOST      bind host for service init (IPv4/IPv6, overrides listen host)
  --auth MODE      X11 MIT-MAGIC-COOKIE policy: cookie (default) or none
  --force          overwrite an existing config on service init`
export { USAGE as MESH_USAGE }
const config_path_of = (read_env, options, flags = {}) => {
  if (typeof flags.config === 'string' && flags.config !== '') return flags.config
  return options.config_path ?? mesh_config_path(read_env)
}
const control_path_of = (read_env, options) => {
  if (typeof options.control_path === 'string' && options.control_path !== '') return options.control_path
  const override = read_env('DOMINUX_MESH_CONTROL')
  if (typeof override === 'string' && override !== '') return override
  const runtime = read_env('DOMINUX_RUNTIME_DIR')
  return control_path(typeof runtime === 'string' && runtime !== '' ? runtime : `${RUNTIME_DIR}/dominux`)
}
const request_fn = (read_env, options, flags) => {
  if (typeof options.request === 'function') return options.request
  const path = typeof flags.socket === 'string' && flags.socket !== ''
    ? flags.socket
    : control_path_of(read_env, options)
  return (request) => control_request({ path, request, ops: options.ops, timeout_ms: options.timeout_ms })
}
const print_json = (out, value) => out(JSON.stringify(value))
const fail_response = (err, response) => {
  err(
    response instanceof Error
      ? `dominux: mesh control unavailable: ${response.message}`
      : `dominux: ${response.error ?? response.errors?.[0] ?? 'mesh request failed'}`,
  )
  return 1
}
const respond = async (request, flags, out, err, request_function, render = () => {}) => {
  const response = await attempt(() => request_function(request))
  if (response instanceof Error || response.ok === false) return fail_response(err, response)
  if (flags.json === true) print_json(out, response)
  else render(response)
  return 0
}
const trust_of = (
  record,
) => (record.policy?.loopback === true ? ' loopback' : record.policy?.loopback === false ? ' network' : '')
const status_line = (record) => {
  const peers = Array.isArray(record.ready_peers) && record.ready_peers.length > 0 ? record.ready_peers.join(',') : '-'
  return `mesh ${record.node ?? record.host ?? record.id ?? '-'} listen=${record.listen} bound=${
    record.bound === true
  }${trust_of(record)} sessions=${record.sessions ?? 0} peers=${peers} shares=${record.shares ?? 0} views=${
    record.views ?? 0
  }`
}
const peer_line = (peer) =>
  `peer ${String(peer.id).padEnd(16)} ${String(peer.connected ? 'connected' : peer.phase).padEnd(10)} ${
    String(peer.address ?? '-').padEnd(22)
  } role=${peer.role ?? '-'}`
const window_line = (window) => {
  const shared = window.shared === true
    ? `shared:${Array.isArray(window.share_peers) ? window.share_peers.join(',') || 'all' : 'all'}`
    : 'local'
  return `window ${window.window} ${shared} ${window.title ?? ''}`.trimEnd()
}
const print_list = (out, result) => {
  for (const window of result.windows ?? []) out(window_line(window))
  for (const share of result.shares ?? []) {
    out(`share  ${share.window} peers=${Array.isArray(share.peers) ? share.peers.join(',') : 'all'}`)
  }
  for (const peer of result.peers ?? []) out(peer_line(peer))
  for (const view of result.views ?? []) out(`view   ${view.window} -> ${view.peer}`)
}
const peers_of = (flags, positional) => {
  const raw = flags.peers ?? positional
  if (raw === undefined || raw === null) return undefined
  return Array.isArray(raw) ? raw : String(raw).split(',').map((item) => item.trim()).filter((item) => item !== '')
}
const require_window = (err, verb, window) => {
  if (typeof window === 'string' && window !== '') return true
  err(`dominux: mesh ${verb} needs a window`)
  return false
}
const status_verb = (flags, out, err, request) =>
  respond({ id: 1, op: 'status' }, flags, out, err, request, (response) => out(status_line(response)))
const list_verb = (flags, out, err, request) =>
  respond({ id: 1, op: 'list' }, flags, out, err, request, (response) => print_list(out, response))
const share_verb = (args, flags, out, err, request) => {
  const window = args[0]
  if (!require_window(err, 'share', window)) return USAGE_CODE
  const peers = peers_of(flags, args.length > 1 ? args.slice(1).join(',') : undefined)
  const payload = { id: 1, op: 'share', window, ...(peers === undefined ? {} : { peers }) }
  return respond(
    payload,
    flags,
    out,
    err,
    request,
    (response) =>
      out(
        `shared ${response.window} peers=${
          response.peers === null || response.peers === undefined ? 'all' : response.peers.join(',')
        }`,
      ),
  )
}
const unshare_verb = (args, flags, out, err, request) => {
  const window = args[0]
  if (!require_window(err, 'unshare', window)) return USAGE_CODE
  return respond(
    { id: 1, op: 'unshare', window },
    flags,
    out,
    err,
    request,
    (response) => out(`unshared ${response.window}`),
  )
}
const open_verb = (args, flags, out, err, request) => {
  const window = args[0], peer = typeof flags.peer === 'string' && flags.peer !== '' ? flags.peer : args[1]
  if (!require_window(err, 'open', window)) return USAGE_CODE
  if (typeof peer !== 'string' || peer === '') {
    err('dominux: mesh open needs --peer NAME')
    return USAGE_CODE
  }
  return respond(
    { id: 1, op: 'open', peer, window },
    flags,
    out,
    err,
    request,
    (response) => out(`opened ${response.window} from ${response.peer}`),
  )
}
const move_verb = (args, flags, out, err, request) => {
  const window = args[0], to = typeof flags.to === 'string' && flags.to !== '' ? flags.to : args[1]
  if (!require_window(err, 'move', window)) return USAGE_CODE
  if (typeof to !== 'string' || to === '') {
    err('dominux: mesh move needs --to NAME')
    return USAGE_CODE
  }
  return respond(
    { id: 1, op: 'move', window, to },
    flags,
    out,
    err,
    request,
    (response) => out(`moved ${response.window} ${response.from} -> ${response.to}`),
  )
}
const redact_config = (config) => {
  if (config === null || typeof config !== 'object') return config
  const peers = Object.fromEntries(
    Object.entries(config.peers ?? {}).map(([name, peer]) => [name, { ...peer, token: '<redacted>' }]),
  )
  return { ...config, peers }
}
const config_listen = (config) => {
  if (config.bind_host === undefined) return config.listen
  const parsed = parse_host_port(config.listen)
  return format_host_port(config.bind_host, parsed?.port ?? 7444)
}
const policy_line = (config) => {
  const policy = mesh_bind_policy({ listen: config_listen(config) })
  const trust = policy.loopback ? 'loopback' : 'network (HMAC token auth; use WireGuard/Tailscale or firewall)'
  return `policy:  bind=${policy.host ?? '-'} trust=${trust} x11_auth=${config.auth ?? 'cookie'}`
}
const describe_service = (
  info,
) => [
  `config:  ${info.config_path}`,
  `control: ${info.control_path}`,
  `running: ${info.running ? 'yes' : 'no'}`,
  info.config === null
    ? `config error: ${info.config_error ?? 'unavailable'}`
    : `id: ${info.config.id}  listen: ${config_listen(info.config)}  peers: ${
      Object.keys(info.config.peers ?? {}).length
    }`,
  ...(info.config === null ? [] : [policy_line(info.config)]),
]
const service_status = async (flags, out, err, read_env, options, request_function) => {
  const config_path = config_path_of(read_env, options, flags)
  const loaded = await load_config({ path: config_path, io: options.config_io }).catch(the_error)
  const control = typeof flags.socket === 'string' && flags.socket !== ''
    ? flags.socket
    : control_path_of(read_env, options)
  const response = await attempt(() => request_function({ id: 1, op: 'status' }))
  const running = !(response instanceof Error) && response.ok !== false
  const info = {
    config_path,
    control_path: control,
    running,
    status: running ? response : null,
    config: loaded?.ok ? redact_config(loaded.config) : null,
    config_error: loaded?.ok ? null : loaded?.errors?.join('; ') ?? 'unavailable',
  }
  if (flags.json === true) print_json(out, info)
  else for (const line of describe_service(info)) out(line)
  return 0
}
const listen_flag = (flags) => {
  const listen = typeof flags.listen === 'string' && flags.listen.trim() !== '' ? flags.listen.trim() : null
  const bind = typeof flags.bind === 'string' && flags.bind.trim() !== '' ? flags.bind.trim() : null
  if (bind === null) return listen === null ? {} : { listen }
  const checked = validate_bind_host(bind)
  if (!checked.ok) return { error: checked.errors[0] }
  const parsed = parse_host_port(listen ?? `${MESH_DEFAULT_BIND_HOST}:7444`)
  return parsed === null
    ? { error: 'listen must be host:port' }
    : { listen: format_host_port(checked.host, parsed.port) }
}
const auth_flag = (flags) => {
  if (flags.auth === undefined) return {}
  const value = typeof flags.auth === 'string' ? flags.auth.trim() : flags.auth
  return AUTH_MODES.includes(value) ? { auth: value } : { error: `auth must be one of ${AUTH_MODES.join(', ')}` }
}
const init_raw_config = (id, flags) => {
  const listen = listen_flag(flags)
  if (listen.error !== undefined) return new Error(listen.error)
  const auth = auth_flag(flags)
  if (auth.error !== undefined) return new Error(auth.error)
  const raw = { id, ...listen, ...auth }
  if (typeof flags.displays === 'string' && flags.displays !== '') {
    raw.displays = flags.displays.split(',').map((item) => item.trim())
  }
  return raw
}
const service_init = async (flags, out, err, read_env, options) => {
  const id = typeof flags.id === 'string' ? flags.id.trim() : ''
  if (id === '') {
    err('dominux: mesh service init needs --id NAME')
    return USAGE_CODE
  }
  const path = config_path_of(read_env, options, flags)
  const existing = await load_config({ path, io: options.config_io }).catch(the_error)
  if (existing?.ok && flags.force !== true) {
    err(`dominux: ${path} already exists (use --force to overwrite)`)
    return 1
  }
  const raw = init_raw_config(id, flags)
  if (raw instanceof Error) {
    err(`dominux: ${raw.message}`)
    return 1
  }
  const policy = mesh_bind_policy({ listen: raw.listen ?? `${MESH_DEFAULT_BIND_HOST}:7444` })
  if (!policy.ok) {
    for (const error of policy.errors) err(`dominux: ${error}`)
    return 1
  }
  for (const warning of policy.warnings) err(`dominux: warning: ${warning}`)
  const saved = await save_config(raw, { path, io: options.config_io }).catch(the_error)
  if (saved instanceof Error || !saved?.ok) {
    for (const error of saved instanceof Error ? [saved.message] : saved?.errors ?? ['save failed']) {
      err(`dominux: ${error}`)
    }
    return 1
  }
  if (flags.json === true) print_json(out, { ok: true, path: saved.path, config: redact_config(saved.config) })
  else out(`wrote ${saved.path}`)
  return 0
}
const service_show = async (flags, out, err, read_env, options) => {
  const path = config_path_of(read_env, options, flags)
  const loaded = await load_config({ path, io: options.config_io }).catch(the_error)
  if (loaded instanceof Error || !loaded?.ok) {
    for (const error of loaded instanceof Error ? [loaded.message] : loaded?.errors ?? ['config unavailable']) {
      err(`dominux: ${error}`)
    }
    return 1
  }
  if (flags.json === true) print_json(out, redact_config(loaded.config))
  else out(JSON.stringify(redact_config(loaded.config), null, 2))
  return 0
}
const service_verb = (args, flags, out, err, read_env, options, request_function) => {
  const sub = args[0] ?? 'status'
  if (sub === 'status') return service_status(flags, out, err, read_env, options, request_function)
  if (sub === 'init') return service_init(flags, out, err, read_env, options)
  if (sub === 'show') return service_show(flags, out, err, read_env, options)
  err(`dominux: unknown mesh service verb ${sub}`)
  return USAGE_CODE
}
export const run = async (argv = [], flags = {}, options = {}) => {
  const out = out_of(options), err = err_of(options), read_env = options.read_env ?? env
  const parsed = parse(argv)
  const merged_flags = { ...parsed.flags, ...flags }
  if (merged_flags.help === true || merged_flags.h === true) {
    out(USAGE)
    return 0
  }
  const request_function = request_fn(read_env, options, merged_flags)
  const [verb = 'status', ...args] = parsed.positional
  if (verb === 'status') return status_verb(merged_flags, out, err, request_function)
  if (verb === 'list') return list_verb(merged_flags, out, err, request_function)
  if (verb === 'share') return share_verb(args, merged_flags, out, err, request_function)
  if (verb === 'unshare') return unshare_verb(args, merged_flags, out, err, request_function)
  if (verb === 'open') return open_verb(args, merged_flags, out, err, request_function)
  if (verb === 'move') return move_verb(args, merged_flags, out, err, request_function)
  if (verb === 'service') return service_verb(args, merged_flags, out, err, read_env, options, request_function)
  err(`dominux: unknown mesh verb ${verb}`)
  err(USAGE)
  return USAGE_CODE
}
