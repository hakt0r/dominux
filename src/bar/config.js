import { env, readFile } from 'rt:io'
import { clamp_milli } from '../display.js'
import { the_error, the_null } from '../async.js'
const THEME_KEYS = Object.freeze([
  'bg',
  'panel',
  'border',
  'accent',
  'text',
  'dim',
  'violet',
  'good',
  'warn',
  'bad',
  'neon',
])
const POSITIONS = Object.freeze(['top', 'bottom']), TRAY_MODES = Object.freeze(['auto', 'embedded', 'service'])
export const CONFIG_VERSION = 2
export const DEFAULT_CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  height: 24,
  fps: 20,
  scale: null,
  width: 0,
  position: 'top',
  tray: true,
  dock: true,
  tray_mode: 'auto',
  dock_width: 96,
  notifications: true,
  sni: true,
  theme: {},
})
const HEX = /^#[0-9a-f]{6}$/i,
  LIMITS = Object.freeze({ height: [8, 128], fps: [0, 240], scale: [1, 8], width: [0, 16384], dock_width: [0, 512] })

const clamp = (value, low, high, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? Math.max(low, Math.min(high, Math.round(parsed))) : fallback
}
const theme_of = (raw) => {
  const source = raw.theme !== undefined && raw.theme !== null && typeof raw.theme === 'object' ? raw.theme : raw,
    theme = {}
  for (const key of THEME_KEYS) if (typeof source[key] === 'string' && HEX.test(source[key])) theme[key] = source[key]
  return theme
}
const migrate_config = (raw) => {
  if (Number(raw.version) >= CONFIG_VERSION) return raw
  const legacy_rate = raw.fps !== undefined && raw.fps !== null && Number(raw.fps) === 0
  return legacy_rate ? { ...raw, fps: DEFAULT_CONFIG.fps } : raw
}
export const normalize_config = (raw = {}, overrides = {}) => {
  const merged = { ...DEFAULT_CONFIG, ...(raw ?? {}), ...(overrides ?? {}) },
    number = (key, fallback) => clamp(merged[key], ...LIMITS[key], fallback)
  const nullable = merged.scale === null || merged.scale === undefined
  return {
    version: CONFIG_VERSION,
    height: number('height', DEFAULT_CONFIG.height),
    fps: number('fps', DEFAULT_CONFIG.fps),
    scale: nullable ? null : number('scale', DEFAULT_CONFIG.scale),
    width: number('width', DEFAULT_CONFIG.width),
    position: POSITIONS.includes(merged.position) ? merged.position : DEFAULT_CONFIG.position,
    tray: merged.tray !== false,
    dock: merged.dock !== false,
    tray_mode: TRAY_MODES.includes(merged.tray_mode) ? merged.tray_mode : DEFAULT_CONFIG.tray_mode,
    dock_width: number('dock_width', DEFAULT_CONFIG.dock_width),
    notifications: merged.notifications !== false,
    sni: merged.sni !== false,
    theme: theme_of(raw),
  }
}
export const frame_interval_ms = (fps) => (fps > 0 ? 1000 / fps : 0)
export const scaled_geometry = (config, milli = 1000) => {
  const ratio = clamp_milli(milli) / 1000
  return Object.freeze({
    height: clamp(config.height * ratio, ...LIMITS.height, DEFAULT_CONFIG.height),
    dock_width: clamp(config.dock_width * ratio, ...LIMITS.dock_width, DEFAULT_CONFIG.dock_width),
  })
}
export const parse_config = (text) => {
  let parsed = null
  try {
    parsed = JSON.parse(String(text))
  } catch {
    return new Error('bar config is not valid JSON')
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    ? migrate_config(parsed)
    : new Error('bar config must be a JSON object')
}
export const config_path = (override) => {
  if (typeof override === 'string' && override !== '') return override
  const base = env('XDG_CONFIG_HOME'), home = env('HOME') ?? '/'
  return `${base !== null && base !== '' ? base : `${home}/.config`}/dominux/bar.json`
}
export const load_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await Promise.resolve().then(() => parse_config(text)).catch(the_error)
  if (!(parsed instanceof Error)) return parsed
  console.error(`dominux bar: ${path}: ${parsed.message}; using defaults`)
  return {}
}
export const sample_config = () => `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`
