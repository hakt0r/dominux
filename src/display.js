import { env, mkdir, readFile, rename, writeFile } from 'rt:io'
import { as_false, as_true, the_null } from './async.js'
export const BASE_DPI = 96
const MIN_MILLI = 750, MAX_MILLI = 3000
export const DEFAULT_MILLI = 1000
const WAYLAND_UNIT = 120
const dirname = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export const runtime_dir = (read_env = env) => read_env('XDG_RUNTIME_DIR') || '/tmp'
export const display_path_in = (runtime) => `${runtime}/dominux/display.json`
export const display_path = (read_env = env) => read_env('DOMINUX_DISPLAY') || display_path_in(runtime_dir(read_env))
export const clamp_milli = (value) => {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_MILLI
  return Math.round(Math.max(MIN_MILLI, Math.min(MAX_MILLI, number)))
}
export const milli_from_dpi = (dpi) => clamp_milli((Number(dpi) || BASE_DPI) * 1000 / BASE_DPI)
export const dpi_from_milli = (milli) => Math.round(clamp_milli(milli) * BASE_DPI / 1000)
export const sixths_from_milli = (milli) => Math.round(clamp_milli(milli) * WAYLAND_UNIT / 1000)
const number_milli = (
  number,
) => (Number.isFinite(number) && number > 0 ? clamp_milli(number > 10 ? number : number * 1000) : null)
export const parse_scale = (text) => {
  const raw = String(text ?? '').trim(), percent = /^(\d+(?:\.\d+)?)%$/.exec(raw)
  if (percent !== null) return clamp_milli(Number(percent[1]) * 10)
  return number_milli(Number(raw))
}
const optional_milli = (value) => {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return optional_milli(value.milli)
  const raw = String(value ?? '').trim()
  if (raw === '') return null
  if (raw.endsWith('%')) return parse_scale(raw)
  return number_milli(Number(raw))
}
const output_entry = (key, value) => {
  const milli = optional_milli(value)
  return milli === null || typeof key !== 'string' || key.trim() === '' ? null : [key.trim(), milli]
}
const parse_output_scales = (raw) => {
  const entries = Array.isArray(raw)
    ? raw.map((
      item,
    ) => (item !== null && typeof item === 'object'
      ? output_entry(String(item.name ?? item.id ?? ''), item.milli ?? item)
      : null)
    )
    : raw !== null && typeof raw === 'object'
    ? Object.entries(raw).map(([key, value]) => output_entry(key, value))
    : []
  const kept = entries.filter((entry) => entry !== null)
  return kept.length === 0 ? null : Object.freeze(Object.fromEntries(kept))
}
export const scale_of = (milli, at = Date.now(), options = {}) => {
  if (at !== null && typeof at === 'object') {
    options = at
    at = Date.now()
  }
  const kept = clamp_milli(milli),
    record = { milli: kept, dpi: dpi_from_milli(kept), at },
    outputs = parse_output_scales(options.outputs)
  const fallback = optional_milli(options.fallback)
  if (outputs !== null) record.outputs = outputs
  if (fallback !== null) record.fallback = fallback
  return Object.freeze(record)
}
export const milli_for_output = (scale, key, fallback = DEFAULT_MILLI) => {
  const outputs = scale?.outputs ?? null
  for (const candidate of Array.isArray(key) ? key : [key]) {
    if (candidate === null || candidate === undefined) continue
    const value = outputs?.[String(candidate)]
    if (value !== undefined) return clamp_milli(value)
  }
  if (Number.isFinite(Number(scale?.fallback)) && Number(scale.fallback) > 0) return clamp_milli(scale.fallback)
  return clamp_milli(scale?.milli ?? fallback)
}
export const parse_display = (text, fallback = DEFAULT_MILLI) => {
  let raw = null
  try {
    raw = JSON.parse(text)
  } catch {
    raw = null
  }
  if (raw === null || typeof raw !== 'object') return scale_of(fallback, 0)
  const milli = Number(raw.milli), base = Number.isFinite(milli) && milli > 0 ? milli : milli_from_dpi(raw.dpi)
  return scale_of(base, Number(raw.at) || 0, {
    outputs: raw.outputs ?? raw.perOutput ?? raw.outputScales,
    fallback: raw.fallback ?? raw.outputFallback,
  })
}
export const read_display = async (path, { read = readFile, fallback = DEFAULT_MILLI } = {}) => {
  const text = await read(path, { encoding: 'utf8' }).catch(the_null)
  return text === null ? scale_of(fallback, 0) : parse_display(text, fallback)
}
export const write_display = async (path, scale, { write = writeFile, make = mkdir, move = rename } = {}) => {
  const record = scale_of(scale.milli ?? scale, scale.at ?? Date.now(), {
    outputs: scale.outputs,
    fallback: scale.fallback,
  })
  await make(dirname(path)).catch(the_null)
  const temp = `${path}.tmp`
  if (!(await write(temp, `${JSON.stringify(record)}\n`).then(as_true, as_false))) return false
  return move(temp, path).then(as_true, as_false)
}
