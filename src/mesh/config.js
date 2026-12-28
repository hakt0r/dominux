import { attempt } from '../async.js'
import { is_object, unique } from './checks.js'
import { chmod, env, mkdir, readFile, remove, rename, writeFile } from 'rt:io'
import { MAX_PAYLOAD_BYTES } from './wire.js'
import { AUTH_MODES, parse_host_port, validate_bind_host } from './bind.js'
export {
  AUTH_MODES,
  COOKIE_AUTH,
  DEFAULT_X11_AUTH_FILE,
  format_host_port,
  is_loopback,
  is_loopback_host,
  is_wildcard_host,
  mesh_bind_policy,
  MESH_DEFAULT_BIND_HOST,
  NO_AUTH,
  parse_bind_host,
  parse_host_port,
  parse_x11_bind_flags,
  resolve_x11_bind_host,
  validate_bind_host,
  x11_auth_policy,
  x11_bind_policy,
  X11_DEFAULT_BIND_HOST,
} from './bind.js'
export const DEFAULT_LISTEN = '127.0.0.1:7444'
export const DEFAULT_DISPLAYS = Object.freeze([':1'])
export const DEFAULT_FPS = 20
export const MIN_FPS = 1
export const MAX_FPS = 120
export const DEFAULT_MAX_FRAME_BYTES = MAX_PAYLOAD_BYTES
export const TOKEN_BYTES = 32
export const SHARE_MODES = Object.freeze(['manual'])
export const DEFAULT_SHARE = Object.freeze({ mode: 'manual', include_override_redirect: true })
const CONFIG_MODE = 0o600
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/
const DISPLAY_PATTERN = /^:\d+(?:\.\d+)?$/
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/
const trim_string = (value) => (typeof value === 'string' ? value.trim() : value)
const decode_base64 = (text) => {
  if (typeof text !== 'string') return null
  const clean = text.trim()
  if (clean === '' || clean.length % 4 === 1 || !BASE64_PATTERN.test(clean)) return null
  const padded = clean.endsWith('=') ? clean : clean + '='.repeat((4 - clean.length % 4) % 4)
  const out = []
  for (let index = 0; index < padded.length; index += 4) {
    const a = BASE64.indexOf(padded[index]), b = BASE64.indexOf(padded[index + 1])
    const c = padded[index + 2] === '=' ? 0 : BASE64.indexOf(padded[index + 2])
    const d = padded[index + 3] === '=' ? 0 : BASE64.indexOf(padded[index + 3])
    if (a < 0 || b < 0 || c < 0 || d < 0) return null
    const value = (a << 18) | (b << 12) | (c << 6) | d
    out.push((value >> 16) & 0xff)
    if (padded[index + 2] !== '=') out.push((value >> 8) & 0xff)
    if (padded[index + 3] !== '=') out.push(value & 0xff)
  }
  return Uint8Array.from(out)
}
const encode_base64 = (bytes) => {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  let out = ''
  for (let index = 0; index < input.length; index += 3) {
    const a = input[index]
    const b = index + 1 < input.length ? input[index + 1] : 0
    const c = index + 2 < input.length ? input[index + 2] : 0
    const value = (a << 16) | (b << 8) | c
    out += BASE64[(value >> 18) & 63] + BASE64[(value >> 12) & 63]
    out += index + 1 < input.length ? BASE64[(value >> 6) & 63] : '='
    out += index + 2 < input.length ? BASE64[value & 63] : '='
  }
  return out
}
export const decode_token = (text) => {
  const bytes = decode_base64(text)
  if (bytes === null) return { ok: false, errors: ['token must be base64'] }
  return bytes.length === TOKEN_BYTES
    ? { ok: true, bytes }
    : { ok: false, errors: [`token must decode to ${TOKEN_BYTES} bytes`] }
}
export const encode_token = (bytes) => encode_base64(bytes)
export const mesh_config_path = (read_env = env) => {
  const base = read_env('XDG_CONFIG_HOME') ?? `${read_env('HOME') ?? '/'}/.config`
  return `${base}/dominux/mesh.json`
}
const normalize_peer = (raw) => {
  const source = is_object(raw) ? raw : {}
  return {
    address: trim_string(source.address),
    token: trim_string(source.token),
    allow_clipboard: source.allow_clipboard === true,
    allow_input: source.allow_input === true,
  }
}
const normalize_alias = (source, keys) => {
  for (const key of keys) if (source[key] !== undefined) return trim_string(source[key])
  return undefined
}
export const normalize_config = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  const peers_source = is_object(source.peers) ? source.peers : {}
  const share_source = is_object(source.share) ? source.share : {}
  const bind_host = normalize_alias(source, ['bind_host', 'bindHost'])
  const auth = normalize_alias(source, ['auth', 'x11_auth'])
  return {
    id: source.id === undefined ? '' : trim_string(source.id),
    displays: Array.isArray(source.displays) ? unique(source.displays.map(trim_string)) : [...DEFAULT_DISPLAYS],
    listen: source.listen === undefined ? DEFAULT_LISTEN : trim_string(source.listen),
    ...(bind_host === undefined ? {} : { bind_host }),
    ...(auth === undefined ? {} : { auth }),
    peers: Object.fromEntries(
      Object.keys(peers_source).sort().map((name) => [name, normalize_peer(peers_source[name])]),
    ),
    share: {
      mode: share_source.mode === undefined ? DEFAULT_SHARE.mode : share_source.mode,
      include_override_redirect: share_source.include_override_redirect === undefined
        ? DEFAULT_SHARE.include_override_redirect
        : share_source.include_override_redirect,
    },
    fps: source.fps === undefined ? DEFAULT_FPS : source.fps,
    max_frame_bytes: source.max_frame_bytes === undefined ? DEFAULT_MAX_FRAME_BYTES : source.max_frame_bytes,
    mdns: source.mdns === true,
  }
}
const displays_errors = (errors, raw) => {
  if (raw.displays === undefined) return
  if (!Array.isArray(raw.displays) || raw.displays.length === 0) {
    errors.push('displays must be a non-empty array')
    return
  }
  const seen = new Set()
  raw.displays.forEach((item, index) => {
    if (typeof item !== 'string' || !DISPLAY_PATTERN.test(item.trim())) {
      errors.push(`displays[${index}] must look like :1`)
    } else if (seen.has(item.trim())) errors.push(`displays repeats ${item.trim()}`)
    else seen.add(item.trim())
  })
}
const peer_errors = (errors, name, raw) => {
  const label = `peer ${name}`
  if (!ID_PATTERN.test(name)) errors.push(`peer name ${JSON.stringify(name)} is invalid`)
  if (!is_object(raw)) {
    errors.push(`${label} must be an object`)
    return
  }
  if (parse_host_port(raw.address) === null) errors.push(`${label} address must be host:port`)
  const token = decode_token(raw.token)
  if (!token.ok) errors.push(`${label} ${token.errors[0]}`)
  for (const key of ['allow_clipboard', 'allow_input']) {
    if (raw[key] !== undefined && typeof raw[key] !== 'boolean') errors.push(`${label} ${key} must be a boolean`)
  }
}
const config_errors = (raw, config) => {
  const errors = []
  if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id.trim())) errors.push('id must be a valid host id')
  displays_errors(errors, raw)
  if (parse_host_port(config.listen) === null) errors.push('listen must be host:port')
  if (config.bind_host !== undefined && !validate_bind_host(config.bind_host).ok) {
    errors.push('bind_host must be a valid IPv4/IPv6 address or hostname')
  }
  if ((raw.auth !== undefined || raw.x11_auth !== undefined) && !AUTH_MODES.includes(config.auth)) {
    errors.push(`auth must be one of ${AUTH_MODES.join(', ')}`)
  }
  if (raw.peers !== undefined) {
    if (!is_object(raw.peers)) errors.push('peers must be an object')
    else for (const [name, peer] of Object.entries(raw.peers)) peer_errors(errors, name, peer)
  }
  if (raw.share !== undefined) {
    if (!is_object(raw.share)) errors.push('share must be an object')
    else {
      if (raw.share.mode !== undefined && !SHARE_MODES.includes(raw.share.mode)) {
        errors.push(`share.mode must be one of ${SHARE_MODES.join(', ')}`)
      }
      if (
        raw.share.include_override_redirect !== undefined && typeof raw.share.include_override_redirect !== 'boolean'
      ) {
        errors.push('share.include_override_redirect must be a boolean')
      }
    }
  }
  if (!Number.isInteger(config.fps) || config.fps < MIN_FPS || config.fps > MAX_FPS) {
    errors.push(`fps must be an integer from ${MIN_FPS} to ${MAX_FPS}`)
  }
  if (
    !Number.isInteger(config.max_frame_bytes) || config.max_frame_bytes < 1 ||
    config.max_frame_bytes > MAX_PAYLOAD_BYTES
  ) errors.push(`max_frame_bytes must be an integer from 1 to ${MAX_PAYLOAD_BYTES}`)
  if (raw.mdns !== undefined && typeof raw.mdns !== 'boolean') errors.push('mdns must be a boolean')
  return errors
}
export const validate_config = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['mesh config must be an object'] }
  const config = normalize_config(raw)
  const errors = config_errors(raw, config)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config }
}
export const parse_config = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['mesh config text must be a string'] }
  try {
    return validate_config(JSON.parse(text))
  } catch (error) {
    return { ok: false, errors: [`invalid mesh config JSON: ${error.message}`] }
  }
}
export const serialize_config = (raw = {}) => {
  const checked = validate_config(raw)
  return checked.ok
    ? { ok: true, text: `${JSON.stringify(checked.config, null, 2)}\n`, config: checked.config }
    : checked
}
export const load_config = async (options = {}) => {
  const path = options.path ?? mesh_config_path(options.env)
  const read = options.io?.read ?? readFile
  const text = await attempt(() => read(path, { encoding: 'utf8' }))
  return text instanceof Error ? { ok: false, errors: [`cannot read ${path}: ${text.message}`] } : parse_config(text)
}
const random_suffix = () => {
  const bytes = new Uint8Array(6)
  globalThis.crypto.getRandomValues(bytes)
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}
const parent_of = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const save_config = async (raw, options = {}) => {
  const checked = validate_config(raw)
  if (!checked.ok) return checked
  const path = options.path ?? mesh_config_path(options.env)
  const io = options.io ?? {}
  const write = io.write ?? writeFile
  const move = io.rename ?? rename
  const remove_file = io.remove ?? remove
  const make_dir = io.mkdir ?? mkdir
  const set_mode = io.chmod ?? chmod
  const suffix = typeof io.suffix === 'function' ? io.suffix() : io.suffix ?? random_suffix()
  const temp = `${path}.tmp-${suffix}`
  const cleanup = () => attempt(() => remove_file(temp))
  await attempt(() => make_dir(parent_of(path)))
  const written = await attempt(() => write(temp, `${JSON.stringify(checked.config, null, 2)}\n`))
  if (written instanceof Error) {
    await cleanup()
    return { ok: false, errors: [`cannot write ${temp}: ${written.message}`] }
  }
  const mode = await attempt(() => set_mode(temp, CONFIG_MODE))
  if (mode instanceof Error) {
    await cleanup()
    return { ok: false, errors: [`cannot chmod ${temp}: ${mode.message}`] }
  }
  const moved = await attempt(() => move(temp, path))
  if (moved instanceof Error) {
    await cleanup()
    return { ok: false, errors: [`cannot replace ${path}: ${moved.message}`] }
  }
  return { ok: true, path, config: checked.config }
}
