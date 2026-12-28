// config — audio.json defaults, merge and validation (error values).

import { readFile, stat } from 'rt:io'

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

const KNOWN_KEYS = new Set([
  'latency_preset',
  'sample_rate',
  'flat_volumes',
  'suspend_timeout_ms',
  'mlock',
  'pro_audio',
  'bt_a2dp',
  'bt_prefer_default',
  'protocols',
])
const the_error = (error) => error
const the_null = () => null
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')
const strip = (path) => path.replace(/\/+$/, '')

export const default_config = () => ({
  ...DEFAULT_CONFIG,
  protocols: { ...DEFAULT_CONFIG.protocols },
})

export const normalize_config = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  const protocols = is_object(source.protocols) ? source.protocols : {}
  return {
    latency_preset: source.latency_preset === undefined ? DEFAULT_CONFIG.latency_preset : source.latency_preset,
    sample_rate: source.sample_rate === undefined ? DEFAULT_CONFIG.sample_rate : source.sample_rate,
    flat_volumes: source.flat_volumes === undefined ? DEFAULT_CONFIG.flat_volumes : source.flat_volumes,
    suspend_timeout_ms: source.suspend_timeout_ms === undefined
      ? DEFAULT_CONFIG.suspend_timeout_ms
      : source.suspend_timeout_ms,
    mlock: source.mlock === undefined ? DEFAULT_CONFIG.mlock : source.mlock,
    pro_audio: source.pro_audio === undefined ? DEFAULT_CONFIG.pro_audio : source.pro_audio,
    bt_a2dp: source.bt_a2dp === undefined ? DEFAULT_CONFIG.bt_a2dp : source.bt_a2dp,
    bt_prefer_default: source.bt_prefer_default === undefined
      ? DEFAULT_CONFIG.bt_prefer_default
      : source.bt_prefer_default,
    protocols: {
      pulse: protocols.pulse === undefined ? DEFAULT_CONFIG.protocols.pulse : protocols.pulse,
      pipewire: protocols.pipewire === undefined ? DEFAULT_CONFIG.protocols.pipewire : protocols.pipewire,
    },
  }
}

const config_errors = (raw, config) => {
  const errors = []
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) errors.push(`unknown config key: ${key}`)
  }
  if (!Object.hasOwn(LATENCY_PRESETS, config.latency_preset)) {
    errors.push(`latency_preset must be one of ${Object.keys(LATENCY_PRESETS).join(', ')}`)
  }
  if (!Number.isInteger(config.sample_rate) || config.sample_rate < MIN_SAMPLE_RATE || config.sample_rate > MAX_SAMPLE_RATE) {
    errors.push(`sample_rate must be an integer from ${MIN_SAMPLE_RATE} to ${MAX_SAMPLE_RATE}`)
  }
  if (typeof config.flat_volumes !== 'boolean') errors.push('flat_volumes must be a boolean')
  for (const key of ['mlock', 'pro_audio', 'bt_a2dp', 'bt_prefer_default']) {
    if (typeof config[key] !== 'boolean') errors.push(`${key} must be a boolean`)
  }
  if (!Number.isInteger(config.suspend_timeout_ms) || config.suspend_timeout_ms < 0 ||
    config.suspend_timeout_ms > MAX_SUSPEND_TIMEOUT_MS) {
    errors.push(`suspend_timeout_ms must be an integer from 0 to ${MAX_SUSPEND_TIMEOUT_MS}`)
  }
  if (raw.protocols !== undefined && !is_object(raw.protocols)) {
    errors.push('protocols must be an object')
  } else if (is_object(raw.protocols)) {
    for (const key of Object.keys(raw.protocols)) {
      if (!PROTOCOL_NAMES.includes(key)) errors.push(`unknown protocol: ${key}`)
    }
    for (const name of PROTOCOL_NAMES) {
      if (raw.protocols[name] !== undefined && typeof raw.protocols[name] !== 'boolean') {
        errors.push(`protocols.${name} must be a boolean`)
      }
    }
  }
  return errors
}

export const validate_config = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['audio config must be an object'] }
  const config = normalize_config(raw)
  const errors = config_errors(raw, config)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config }
}

export const parse_config = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['audio config text must be a string'] }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`invalid audio config JSON: ${error.message}`] }
  }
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
    const info = await Promise.resolve().then(() => probe(path)).catch(the_null)
    if (info === null) return { ok: true, config: default_config(), missing: true }
    if (info.is_dir === true) return { ok: false, errors: [`${path} is a directory`] }
  }
  const text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  const content = typeof text === 'string' ? text : new TextDecoder().decode(text)
  return parse_config(content)
}
