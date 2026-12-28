import { attempt } from '../async.js'
import { readFile, stat } from 'rt:io'
import { is_object, nonempty, strip } from './guards.js'
import { parse_json } from './errors.js'
export const LATENCY_PRESETS = Object.freeze({ low: 64, normal: 128, relaxed: 256 })
export const MIN_SAMPLE_RATE = 8000
export const MAX_SAMPLE_RATE = 192000
export const MAX_SUSPEND_TIMEOUT_MS = 3_600_000
export const PROTOCOL_NAMES = Object.freeze(['pulse', 'pipewire'])
export const DEFAULT_CONFIG = Object.freeze({
  latency_preset: 'normal',
  sample_rate: 48000,
  flat_volumes: false,
  suspend_timeout_ms: 5000,
  mlock: false,
  pro_audio: false,
  bt_a2dp: true,
  bt_prefer_default: true,
  protocols: Object.freeze({ pulse: true, pipewire: true }),
})
const SCALAR_KEYS = [
  'latency_preset',
  'sample_rate',
  'flat_volumes',
  'suspend_timeout_ms',
  'mlock',
  'pro_audio',
  'bt_a2dp',
  'bt_prefer_default',
]
const KNOWN_KEYS = new Set(Object.keys(DEFAULT_CONFIG))
const field = (source, key, fallback) => (source[key] === undefined ? fallback : source[key])
export const default_config = () => ({ ...DEFAULT_CONFIG, protocols: { ...DEFAULT_CONFIG.protocols } })
export const normalize_config = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  const protocols = is_object(source.protocols) ? source.protocols : {}
  const config = {
    protocols: {
      pulse: field(protocols, 'pulse', DEFAULT_CONFIG.protocols.pulse),
      pipewire: field(protocols, 'pipewire', DEFAULT_CONFIG.protocols.pipewire),
    },
  }
  for (const key of SCALAR_KEYS) config[key] = field(source, key, DEFAULT_CONFIG[key])
  return config
}
const protocol_errors = (raw) => {
  if (raw.protocols === undefined) return []
  if (!is_object(raw.protocols)) return ['protocols must be an object']
  const errors = []
  for (const key of Object.keys(raw.protocols)) {
    if (!PROTOCOL_NAMES.includes(key)) errors.push(`unknown protocol: ${key}`)
  }
  for (const name of PROTOCOL_NAMES) {
    if (raw.protocols[name] !== undefined && typeof raw.protocols[name] !== 'boolean') {
      errors.push(`protocols.${name} must be a boolean`)
    }
  }
  return errors
}
const config_errors = (raw, config) => {
  const errors = []
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) errors.push(`unknown config key: ${key}`)
  }
  if (!Object.hasOwn(LATENCY_PRESETS, config.latency_preset)) {
    errors.push(`latency_preset must be one of ${Object.keys(LATENCY_PRESETS).join(', ')}`)
  }
  if (
    !Number.isInteger(config.sample_rate) || config.sample_rate < MIN_SAMPLE_RATE ||
    config.sample_rate > MAX_SAMPLE_RATE
  ) {
    errors.push(`sample_rate must be an integer from ${MIN_SAMPLE_RATE} to ${MAX_SAMPLE_RATE}`)
  }
  if (typeof config.flat_volumes !== 'boolean') errors.push('flat_volumes must be a boolean')
  for (const key of ['mlock', 'pro_audio', 'bt_a2dp', 'bt_prefer_default']) {
    if (typeof config[key] !== 'boolean') errors.push(`${key} must be a boolean`)
  }
  if (
    !Number.isInteger(config.suspend_timeout_ms) || config.suspend_timeout_ms < 0 ||
    config.suspend_timeout_ms > MAX_SUSPEND_TIMEOUT_MS
  ) {
    errors.push(`suspend_timeout_ms must be an integer from 0 to ${MAX_SUSPEND_TIMEOUT_MS}`)
  }
  return errors.concat(protocol_errors(raw))
}
export const validate_config = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['audio config must be an object'] }
  const config = normalize_config(raw)
  const errors = config_errors(raw, config)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config }
}
export const parse_config = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['audio config text must be a string'] }
  const parsed = parse_json(text)
  if (parsed instanceof Error) return { ok: false, errors: [`invalid audio config JSON: ${parsed.message}`] }
  return validate_config(parsed)
}
export const config_path = (env = {}) => {
  const source = is_object(env) ? env : {}
  const config_home = nonempty(source.XDG_CONFIG_HOME)
  if (config_home !== '') return `${strip(config_home)}/dominux/audio.json`
  const home = nonempty(source.HOME)
  if (home !== '') return `${strip(home)}/.config/dominux/audio.json`
  return new Error('audio: cannot resolve config path')
}
export const load_config = async (options = {}) => {
  const source = is_object(options) ? options : {}
  const path = source.path ?? config_path(source.env ?? {})
  if (path instanceof Error) return { ok: false, errors: [path.message] }
  const io = is_object(source.io) ? source.io : {}
  const read = typeof io.read === 'function' ? io.read : readFile
  const probe = typeof io.stat === 'function' ? io.stat : source.io === undefined ? stat : null
  if (probe !== null) {
    const info = await attempt(() => probe(path))
    if (info instanceof Error || info === null) return { ok: true, config: default_config(), missing: true }
    if (info.is_dir === true) return { ok: false, errors: [`${path} is a directory`] }
  }
  const text = await attempt(() => read(path, { encoding: 'utf8' }))
  if (text instanceof Error) return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  const content = typeof text === 'string' ? text : new TextDecoder().decode(text)
  return parse_config(content)
}
