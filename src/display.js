// display — the one record that says how big the UI is. The server, the bar and
// the launcher all read the same file, so the scale a client is told can never
// disagree with the scale our own surfaces draw at.
//
// `milli` is the canonical unit (1500 = 1.5x). Wayland's fractional-scale
// protocol speaks 120ths, so `sixths_from_milli` is the only conversion.

import { env, mkdir, readFile, rename, writeFile } from 'rt:io'

export const BASE_DPI = 96
export const MIN_MILLI = 750
export const MAX_MILLI = 3000
export const DEFAULT_MILLI = 1000
const WAYLAND_UNIT = 120
const the_null = () => null
const the_true = () => true

const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export const runtime_dir = (read_env = env) => read_env('XDG_RUNTIME_DIR') || '/tmp'

export const display_path_in = (runtime) => `${runtime}/dominux/display.json`

export const display_path = (read_env = env) =>
  read_env('DOMINUX_DISPLAY') || display_path_in(runtime_dir(read_env))

export const clamp_milli = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_MILLI
  return Math.round(Math.max(MIN_MILLI, Math.min(MAX_MILLI, number)))
}

export const milli_from_dpi = (dpi) => clamp_milli((Number(dpi) || BASE_DPI) * 1000 / BASE_DPI)

export const dpi_from_milli = (milli) => Math.round(clamp_milli(milli) * BASE_DPI / 1000)

export const sixths_from_milli = (milli) => Math.round(clamp_milli(milli) * WAYLAND_UNIT / 1000)

export const parse_scale = (text) => {
  const raw = String(text ?? '').trim()
  const percent = /^(\d+(?:\.\d+)?)%$/.exec(raw)
  if (percent !== null) return clamp_milli(Number(percent[1]) * 10)
  const number = Number(raw)
  if (!Number.isFinite(number) || number <= 0) return null
  return clamp_milli(number > 10 ? number : number * 1000)
}

export const scale_of = (milli, at = Date.now()) => {
  const kept = clamp_milli(milli)
  return Object.freeze({ milli: kept, dpi: dpi_from_milli(kept), at })
}

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export const parse_display = (text, fallback = DEFAULT_MILLI) => {
  const raw = parse_json(text)
  if (raw === null || typeof raw !== 'object') return scale_of(fallback, 0)
  const milli = Number(raw.milli)
  return scale_of(Number.isFinite(milli) && milli > 0 ? milli : milli_from_dpi(raw.dpi), Number(raw.at) || 0)
}

export const read_display = async (path, { read = readFile, fallback = DEFAULT_MILLI } = {}) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? scale_of(fallback, 0) : parse_display(text, fallback)
}

export const write_display = async (path, scale, { write = writeFile, make = mkdir, move = rename } = {}) => {
  const record = scale_of(scale.milli ?? scale, scale.at ?? Date.now())
  const body = `${JSON.stringify(record)}\n`
  await make(dirname(path)).catch(the_null)
  const temp = `${path}.tmp`
  const written = await write(temp, body).then(the_true, () => false)
  if (written === false) return false
  return move(temp, path).then(the_true, () => false)
}
