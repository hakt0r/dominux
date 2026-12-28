import { readFile, env } from 'rt:io'
import { clamp_milli } from '../display.js'

const THEME_KEYS = Object.freeze(['bg', 'panel', 'border', 'accent', 'text', 'dim', 'violet', 'good', 'warn', 'bad', 'neon'])
const POSITIONS = Object.freeze(['top', 'bottom'])
export const DEFAULT_CONFIG = Object.freeze({
  height: 24,
  fps: 0,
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

const HEX = /^#[0-9a-f]{6}$/i
const LIMITS = Object.freeze({
  height: [8, 128],
  fps: [0, 240],
  scale: [1, 8],
  width: [0, 16384],
  dock_width: [0, 512],
})

const the_null = () => null
const the_error = (error) => error

const clamp = (value, low, high, fallback) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.max(low, Math.min(high, Math.round(parsed)))
}

const theme_of = (raw) => {
  const source = raw.theme !== undefined && raw.theme !== null && typeof raw.theme === 'object' ? raw.theme : raw
  const theme = {}
  for (const key of THEME_KEYS) {
    const value = source[key]
    if (typeof value === 'string' && HEX.test(value)) theme[key] = value
  }
  return theme
}

const TRAY_MODES = Object.freeze(['auto', 'embedded', 'service'])

export const normalize_config = (raw = {}, overrides = {}) => {
  const merged = { ...DEFAULT_CONFIG, ...(raw ?? {}), ...(overrides ?? {}) }
  return {
    height: clamp(merged.height, ...LIMITS.height, DEFAULT_CONFIG.height),
    fps: clamp(merged.fps, ...LIMITS.fps, DEFAULT_CONFIG.fps),
    scale: merged.scale === null || merged.scale === undefined ? null : clamp(merged.scale, ...LIMITS.scale, DEFAULT_CONFIG.scale),
    width: clamp(merged.width, ...LIMITS.width, DEFAULT_CONFIG.width),
    position: POSITIONS.includes(merged.position) ? merged.position : DEFAULT_CONFIG.position,
    tray: merged.tray !== false,
    dock: merged.dock !== false,
    tray_mode: TRAY_MODES.includes(merged.tray_mode) ? merged.tray_mode : DEFAULT_CONFIG.tray_mode,
    dock_width: clamp(merged.dock_width, ...LIMITS.dock_width, DEFAULT_CONFIG.dock_width),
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

const PARSE_FAILED = 'bar config is not valid JSON'

export const parse_config = (text) => {
  let parsed = null
  try {
    parsed = JSON.parse(String(text))
  } catch {
    return new Error(PARSE_FAILED)
  }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : new Error('bar config must be a JSON object')
}

export const config_path = (override) => {
  if (typeof override === 'string' && override !== '') return override
  const base = env('XDG_CONFIG_HOME')
  const home = env('HOME') ?? '/'
  return `${base !== null && base !== '' ? base : `${home}/.config`}/dominux/bar.json`
}

export const load_config = async (path) => {
  const text = await readFile(path, { encoding: 'utf8' }).catch(the_null)
  if (text === null) return {}
  const parsed = await Promise.resolve().then(() => parse_config(text)).catch(the_error)
  if (parsed instanceof Error) {
    console.error(`dominux bar: ${path}: ${parsed.message}; using defaults`)
    return {}
  }
  return parsed
}

export const sample_config = () => `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`
