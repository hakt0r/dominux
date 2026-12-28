const HOSTNAME_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/
const IPV6_PATTERN = /^[0-9a-fA-F:.]+$/
const IPV4_LOOPBACK = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/
const IPV4_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}$/
const X11_HOST_FLAGS = Object.freeze(['-listen-host', '-bind-host', '-tcp-host'])

export const X11_DEFAULT_BIND_HOST = '0.0.0.0'
export const MESH_DEFAULT_BIND_HOST = '127.0.0.1'
export const COOKIE_AUTH = 'cookie'
export const NO_AUTH = 'none'
export const AUTH_MODES = Object.freeze([COOKIE_AUTH, NO_AUTH])
export const DEFAULT_X11_AUTH_FILE = '/root/.Xauthority'

export const parse_host_port = (text) => {
  if (typeof text !== 'string') return null
  const value = text.trim()
  if (value === '') return null
  let host = ''
  let port_text = ''
  if (value.startsWith('[')) {
    const end = value.indexOf(']')
    if (end < 2 || value[end + 1] !== ':') return null
    host = value.slice(1, end)
    port_text = value.slice(end + 2)
    if (!IPV6_PATTERN.test(host) || !host.includes(':')) return null
  } else {
    const cut = value.lastIndexOf(':')
    if (cut <= 0) return null
    host = value.slice(0, cut)
    port_text = value.slice(cut + 1)
    if (host.includes(':')) return null
    if (!HOSTNAME_PATTERN.test(host)) return null
  }
  if (!/^\d+$/.test(port_text)) return null
  const port = Number.parseInt(port_text, 10)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null
  return { host, port, text: value }
}

export const is_loopback_host = (host) => {
  const value = String(host ?? '').toLowerCase()
  if (value === 'localhost' || value === '::1') return true
  if (IPV4_LOOPBACK.test(value)) return true
  return false
}

export const is_loopback = (text) => {
  const parsed = parse_host_port(text)
  return parsed !== null && is_loopback_host(parsed.host)
}

export const is_wildcard_host = (host) => {
  const value = String(host ?? '').trim().toLowerCase()
  return value === '*' || value === '0.0.0.0' || value === '::' || value === '0:0:0:0:0:0:0:0'
}

const valid_ipv4 = (host) => {
  if (!IPV4_PATTERN.test(host)) return false
  return host.split('.').every((part) => Number(part) >= 0 && Number(part) <= 255)
}

const valid_ipv6 = (host) => {
  if (!IPV6_PATTERN.test(host) || !host.includes(':')) return false
  const halves = host.split('::')
  if (halves.length > 2) return false
  const groups = halves.flatMap((half) => (half === '' ? [] : half.split(':')))
  if (groups.some((group) => group.length < 1 || group.length > 4)) return false
  return halves.length === 2 ? groups.length <= 7 : groups.length === 8
}

const family_of = (host) => {
  if (host === '*' || is_wildcard_host(host)) return 'wildcard'
  if (valid_ipv4(host)) return 'ipv4'
  if (valid_ipv6(host)) return 'ipv6'
  return 'hostname'
}

export const parse_bind_host = (text) => {
  if (typeof text !== 'string') return null
  let raw = text.trim().toLowerCase()
  if (raw === '') return null
  if (raw.startsWith('[') && raw.endsWith(']')) raw = raw.slice(1, -1)
  if (/^[0-9.]+$/.test(raw) && !valid_ipv4(raw)) return null
  if (raw !== 'localhost' && raw !== '*' && !valid_ipv4(raw) && !valid_ipv6(raw) && !HOSTNAME_PATTERN.test(raw)) return null
  if (raw.includes(':') && !valid_ipv6(raw)) return null
  return {
    host: raw,
    family: family_of(raw),
    loopback: is_loopback_host(raw),
    wildcard: is_wildcard_host(raw),
  }
}

export const validate_bind_host = (text) => {
  const parsed = parse_bind_host(text)
  if (parsed === null) return { ok: false, errors: [`invalid bind host ${JSON.stringify(text)}`] }
  return { ok: true, ...parsed, errors: [] }
}

export const format_host_port = (host, port) => {
  const value = String(host ?? '')
  return value.includes(':') && !value.startsWith('[') ? `[${value}]:${port}` : `${value}:${port}`
}

const missing_path = (path) => path === null || path === undefined || String(path).trim() === ''
const auth_mode_of = (auth, noauth) => {
  if (auth === NO_AUTH || noauth === true) return NO_AUTH
  return COOKIE_AUTH
}

const auth_mode_errors = (auth, noauth) => {
  const errors = []
  if (auth !== undefined && auth !== null && !AUTH_MODES.includes(auth)) errors.push(`auth must be one of ${AUTH_MODES.join(', ')}`)
  if (auth === COOKIE_AUTH && noauth === true) errors.push('-noauth conflicts with cookie auth policy')
  return errors
}

const remote_errors = ({ mode, auth_file, access_control, xhost_open }) => {
  const errors = []
  if (mode === NO_AUTH) errors.push('non-loopback TCP bind requires MIT-MAGIC-COOKIE-1 auth')
  if (missing_path(auth_file)) errors.push('non-loopback TCP bind requires an Xauthority file')
  if (access_control !== true || xhost_open === true) errors.push('non-loopback TCP bind requires X access control enabled (xhost + is forbidden)')
  return errors
}

const remote_warnings = ({ wildcard }) => {
  if (!wildcard) return []
  return ['0.0.0.0 binds every interface; prefer 127.0.0.1 or a specific WireGuard/Tailscale address']
}

const loopback_warnings = ({ mode, access_control, xhost_open }) => {
  const warnings = []
  if (mode === NO_AUTH) warnings.push('TCP with auth disabled is for local testing only')
  if (access_control !== true || xhost_open === true) warnings.push('xhost + disables access control; use only for testing')
  return warnings
}

export const x11_auth_policy = (options = {}) => {
  const host = options.host ?? X11_DEFAULT_BIND_HOST
  const listen_tcp = options.listen_tcp ?? options.listenTcp ?? true
  const noauth = options.noauth ?? options.no_auth ?? false
  const auth = options.auth
  const auth_file = options.auth_file !== undefined
    ? options.auth_file
    : options.authFile !== undefined ? options.authFile : DEFAULT_X11_AUTH_FILE
  const access_control = options.access_control ?? options.accessControl ?? true
  const xhost_open = options.xhost_open ?? options.xhostOpen ?? false
  const bind = validate_bind_host(host)
  const mode = auth_mode_of(auth, noauth)
  const errors = [...bind.errors, ...auth_mode_errors(auth, noauth)]
  const active = listen_tcp === true && bind.ok
  if (active && !bind.loopback) errors.push(...remote_errors({ mode, auth_file, access_control, xhost_open }))
  const warnings = active && !bind.loopback
    ? remote_warnings({ wildcard: bind.wildcard })
    : active ? loopback_warnings({ mode, access_control, xhost_open }) : []
  return {
    ok: errors.length === 0,
    host: bind.host ?? host,
    family: bind.family ?? null,
    loopback: bind.loopback === true,
    wildcard: bind.wildcard === true,
    auth: mode,
    cookie_required: mode === COOKIE_AUTH,
    auth_file,
    access_control_required: active && !bind.loopback,
    errors,
    warnings,
  }
}

export const x11_bind_policy = x11_auth_policy

export const mesh_bind_policy = (options = {}) => {
  if (options.listen_enabled === false || options.listenEnabled === false) {
    return {
      ok: true, listen: null, host: null, port: null, family: null,
      loopback: false, wildcard: false, token_auth_required: true, errors: [], warnings: [],
    }
  }
  const raw = options.listen ?? `${MESH_DEFAULT_BIND_HOST}:7444`
  const parsed = parse_host_port(raw)
  if (parsed === null) {
    return {
      ok: false, listen: raw, host: null, port: null, family: null,
      loopback: false, wildcard: false, token_auth_required: true,
      errors: ['listen must be host:port'], warnings: [],
    }
  }
  const bind = validate_bind_host(parsed.host)
  const errors = [...bind.errors]
  if (!bind.loopback && options.allow_non_loopback === false) errors.push(`mesh listen host ${parsed.host} is not loopback`)
  const warnings = []
  if (bind.ok && !bind.loopback) {
    warnings.push(`mesh listen ${parsed.host} is network reachable; use WireGuard/Tailscale or a firewall; peers still require HMAC token auth`)
  }
  if (bind.wildcard) warnings.push('mesh listen wildcard binds every interface')
  return {
    ok: errors.length === 0,
    listen: parsed.text,
    host: bind.host ?? parsed.host,
    port: parsed.port,
    family: bind.family ?? null,
    loopback: bind.loopback === true,
    wildcard: bind.wildcard === true,
    token_auth_required: true,
    errors,
    warnings,
  }
}

export const resolve_x11_bind_host = ({ flags = {}, config = {} } = {}) => {
  const candidate = flags.listenHost ?? flags.bindHost ?? flags.tcpHost ??
    config.listenHost ?? config.bindHost ?? config.tcpHost ?? X11_DEFAULT_BIND_HOST
  return validate_bind_host(candidate)
}

export const parse_x11_bind_flags = (argv = []) => {
  for (let index = 0; index < argv.length; index++) {
    const token = String(argv[index])
    if (!X11_HOST_FLAGS.includes(token)) continue
    const value = argv[index + 1]
    if (value === undefined) return { ok: false, present: true, flag: token, host: null, errors: [`${token} needs a host`] }
    const checked = validate_bind_host(value)
    return { ...checked, present: true, flag: token }
  }
  return { ok: true, present: false, flag: null, host: null, errors: [] }
}
