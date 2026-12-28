import { env } from 'rt:io'
import { CONFIG_DIR } from '../paths.js'
import { decode_token, mesh_config_path, validate_config as validate_mesh_config } from '../../../src/mesh/config.js'
import {
  format_host_port,
  mesh_bind_policy,
  parse_host_port,
  x11_auth_policy,
  X11_DEFAULT_BIND_HOST,
} from '../../../src/mesh/bind.js'
import { merge_config } from '../../../src/config.js'
import { stat_of } from '../layout.js'
import { attempt } from '../../../src/async.js'
import { env_reader, exists, MESH_WEAK_TOKEN_BYTES, read_json_file, row, text_of } from './common.js'
const mesh_state_root = (read) => {
  const service = text_of(read('DOMINUX_SERVICE_STATE_DIR'))
  if (service !== null) return `${service}/mesh`
  const base = text_of(read('XDG_STATE_HOME'))
  if (base !== null) return `${base}/dominux/mesh`
  const home = text_of(read('HOME'))
  return home === null ? null : `${home}/.local/state/dominux/mesh`
}
const mesh_control_state = async (control, mode) => {
  const info = await stat_of(control)
  if (info instanceof Error) return { state: 'absent', mode }
  const next_mode = Number(info.mode) & 0o777
  return {
    state: (Number(info.mode) & 0o170000) === 0o140000 ? 'live' : 'conflict',
    mode: next_mode,
  }
}
const mesh_runtime_state = async (options) => {
  const read = env_reader(options.env === undefined ? null : options.env)
  const runtime = text_of(options.runtime ?? read('DOMINUX_RUNTIME_DIR'))
  const control = text_of(options.control_path) ?? (runtime === null ? null : `${runtime}/mesh/control`)
  const stateRoot = text_of(options.state_dir) ?? mesh_state_root(read)
  let controlState = text_of(options.control_state)
  let controlMode = Number.isInteger(options.control_mode) ? options.control_mode : null
  if (controlState === null && control !== null) {
    const next = await mesh_control_state(control, controlMode)
    controlState = next.state
    controlMode = next.mode
  }
  const stateInfo = stateRoot === null ? null : await stat_of(stateRoot)
  const stateState = stateInfo === null || stateInfo instanceof Error ? 'absent' : 'present'
  return { control, controlState: controlState ?? 'unset', controlMode, stateRoot, stateState, stateInfo }
}
const mesh_shared_detail = (runtime) =>
  `control=${runtime.controlState}${
    runtime.control === null ? '' : ` (${runtime.control})`
  } state=${runtime.stateState}`
const mesh_mode_issues = async (path, runtime) => {
  const issues = [], info = await stat_of(path)
  if (!(info instanceof Error) && (Number(info.mode) & 0o077) !== 0) {
    issues.push(`${path} mode ${(Number(info.mode) & 0o777).toString(8)} is not 0600`)
  }
  if (runtime.controlState === 'conflict') issues.push(`${runtime.control} is not a unix socket`)
  if (runtime.controlState === 'live' && runtime.controlMode !== null && runtime.controlMode !== 0o600) {
    issues.push(`${runtime.control} mode ${runtime.controlMode.toString(8)} is not 0600`)
  }
  if (
    runtime.stateState === 'present' && !(runtime.stateInfo instanceof Error) &&
    (Number(runtime.stateInfo.mode) & 0o077) !== 0
  ) {
    issues.push(`${runtime.stateRoot} mode ${(Number(runtime.stateInfo.mode) & 0o777).toString(8)} is not 0700`)
  }
  return issues
}
const weak_token_peers = (config) =>
  Object.entries(config.peers ?? {}).filter(([, peer]) => {
    const decoded = decode_token(peer.token)
    return decoded.ok && new Set(decoded.bytes).size < MESH_WEAK_TOKEN_BYTES
  }).map(([name]) => name)
const mesh_bind_detail = (config) => {
  const parsed = parse_host_port(config.listen)
  const listen = config.bind_host !== undefined && parsed !== null
    ? format_host_port(config.bind_host, parsed.port)
    : config.listen
  return mesh_bind_policy({ listen })
}
const mesh_policy_issues = async (path, runtime, config, policy) => {
  const issues = await mesh_mode_issues(path, runtime)
  const weak = weak_token_peers(config)
  if (weak.length > 0) issues.push(`weak token for peer ${weak.join(', ')}`)
  if (!policy.ok) issues.push(...(policy.errors ?? ['mesh bind policy rejected']))
  const auth = config.auth ?? 'cookie'
  if (!policy.loopback && auth !== 'cookie') issues.push('non-loopback mesh bind requires cookie auth')
  return { issues, auth }
}
const mesh_policy_detail = ({ config, policy, auth, shared, warnings }) =>
  `listen=${policy.listen} bind_host=${config.bind_host ?? '-'} trust=${
    policy.loopback ? 'loopback' : 'network (HMAC token)'
  }; peers=${Object.keys(config.peers ?? {}).length} auth=${auth}; config=0600; ${shared}${
    warnings.length > 0 ? `; warning: ${warnings.join('; ')}` : ''
  }`
export const mesh_policy_check = async (options = {}) => {
  const path = options.path ?? mesh_config_path(options.env === undefined ? env : options.env)
  const runtime = await mesh_runtime_state(options), shared = mesh_shared_detail(runtime)
  const loaded = await read_json_file(path)
  if (loaded.ok && loaded.missing) {
    return row('mesh-policy', true, `no mesh config (default 127.0.0.1:7444, token auth, cookie auth); ${shared}`)
  }
  if (!loaded.ok) return row('mesh-policy', false, `invalid ${path}: ${loaded.error}`, 'fix mesh.json')
  const checked = validate_mesh_config(loaded.value)
  if (!checked.ok) {
    return row('mesh-policy', false, (checked.errors ?? ['invalid mesh config']).join('; '), 'fix mesh.json')
  }
  const config = checked.config, policy = mesh_bind_detail(config)
  const { issues, auth } = await mesh_policy_issues(path, runtime, config, policy)
  const warnings = [...(policy.warnings ?? [])]
  if (auth === 'none') warnings.push('mesh auth=none disables X11 cookie auth')
  const ok = issues.length === 0
  const detail = ok ? mesh_policy_detail({ config, policy, auth, shared, warnings }) : issues.join('; ')
  return row('mesh-policy', ok, detail, ok ? null : 'fix mesh.json policy/mode/token issues')
}
const x11_bind_inputs = async (options) => {
  const configPath = options.path ?? '/etc/dominux.json'
  const sessionPath = options.session_path ?? `${CONFIG_DIR}/session.json`
  let fileConfig = options.config ?? null
  if (fileConfig === null) {
    const loaded = await read_json_file(configPath)
    if (!loaded.ok) {
      return { error: row('x11-bind', false, `invalid ${configPath}: ${loaded.error}`, 'fix the server config file') }
    }
    fileConfig = loaded.missing ? {} : loaded.value
  }
  let session = options.session ?? null
  if (session === null) {
    const loaded = await read_json_file(sessionPath)
    session = !loaded.ok || loaded.missing ? {} : loaded.value
  }
  return { fileConfig, session }
}
const x11_argv = (session, options) => {
  const argv = []
  if (session?.noauth !== false) argv.push('-noauth')
  for (const arg of Array.isArray(session?.serverArgs) ? session.serverArgs : []) argv.push(String(arg))
  if (Array.isArray(options.argv)) argv.push(...options.argv.map(String))
  return argv
}
const x11_policy = (options, merged) => {
  const accessControl = options.access_control ?? merged.accessControl ?? true
  const xhostOpen = options.xhost_open ?? merged.xhostOpen ?? false
  return {
    accessControl,
    xhostOpen,
    policy: x11_auth_policy({
      listen_tcp: true,
      host: merged.listenHost ?? X11_DEFAULT_BIND_HOST,
      noauth: merged.noauth === true,
      auth_file: merged.authFile,
      access_control: accessControl,
      xhost_open: xhostOpen,
    }),
  }
}
const x11_bind_issues = async (policy, merged) => {
  const issues = []
  if (!policy.ok) issues.push(...policy.errors)
  if (
    policy.cookie_required && !policy.loopback && typeof merged.authFile === 'string' && merged.authFile !== '' &&
    !await exists(merged.authFile)
  ) {
    issues.push(`auth file ${merged.authFile} missing`)
  }
  return issues
}
const x11_bind_detail = ({ accessControl, xhostOpen, policy }) =>
  `tcp ${policy.host} (${
    policy.loopback ? 'loopback' : policy.wildcard ? 'wildcard' : 'network'
  }); auth=${policy.auth}; access-control=${accessControl ? 'on' : 'off'} xhost=${xhostOpen ? 'open' : 'closed'}${
    policy.warnings.length > 0 ? `; warning: ${policy.warnings.join('; ')}` : ''
  }`
export const x11_bind_check = async (options = {}) => {
  const inputs = await x11_bind_inputs(options)
  if (inputs.error !== undefined) return inputs.error
  const merged = await attempt(() => merge_config(inputs.fileConfig, x11_argv(inputs.session, options)))
  if (merged instanceof Error) return row('x11-bind', false, merged.message, 'fix the server/session options')
  if (!(Array.isArray(merged.listen) && merged.listen.includes('tcp'))) {
    return row(
      'x11-bind',
      true,
      `unix only (no TCP listener); auth=${merged.noauth === true ? 'noauth (local socket)' : 'cookie'}`,
    )
  }
  const { accessControl, xhostOpen, policy } = x11_policy(options, merged)
  const issues = await x11_bind_issues(policy, merged)
  const ok = issues.length === 0
  const detail = ok ? x11_bind_detail({ accessControl, xhostOpen, policy }) : issues.join('; ')
  return row('x11-bind', ok, detail, ok ? null : 'bind loopback or supply -auth and keep xhost access control on')
}
