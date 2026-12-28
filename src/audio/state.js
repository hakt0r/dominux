// state — persisted audio defaults and volumes (default sink/source, per-device, per-app).

import { mkdir, readFile, remove, rename, stat, writeFile } from 'rt:io'
import { valid_cvolume } from './pulse/sample.js'

export const STATE_VERSION = 1
export const STATE_FILE = 'state.json'

const DEFAULT_IO = Object.freeze({ mkdir, readFile, remove, rename, stat, writeFile })
const DECODER = new TextDecoder()
const the_error = (error) => error
const the_null = () => null
const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const normalize_volume = (raw) => {
  if (raw === undefined || raw === null) return null
  if (Array.isArray(raw)) return { channels: raw.length, values: [...raw] }
  if (is_object(raw)) {
    return { channels: raw.channels, values: Array.isArray(raw.values) ? [...raw.values] : raw.values }
  }
  return raw
}

const normalize_entry = (raw) => {
  if (!is_object(raw)) return raw
  return {
    volume: normalize_volume(raw.volume),
    mute: raw.mute === undefined ? false : raw.mute,
  }
}

const normalize_device_entry = (raw) => {
  if (!is_object(raw)) return raw
  const ports = raw.ports === undefined || raw.ports === null ? {} : raw.ports
  return {
    profile: raw.profile === undefined ? null : raw.profile,
    ports: is_object(ports)
      ? {
          input: ports.input === undefined ? null : ports.input,
          output: ports.output === undefined ? null : ports.output,
        }
      : ports,
  }
}

const normalize_map = (raw, entry_of = normalize_entry) => {
  if (raw === undefined || raw === null) return {}
  if (!is_object(raw)) return raw
  return Object.fromEntries(
    Object.entries(raw).map(([name, entry]) => [name, entry_of(entry)]),
  )
}

export const empty_state = () => ({
  version: STATE_VERSION,
  default_sink: '',
  default_source: '',
  sinks: {},
  sources: {},
  streams: {},
  devices: {},
})

export const normalize_state = (raw = {}) => {
  const source = is_object(raw) ? raw : {}
  return {
    version: source.version === undefined ? STATE_VERSION : source.version,
    default_sink: source.default_sink === undefined ? '' : source.default_sink,
    default_source: source.default_source === undefined ? '' : source.default_source,
    sinks: normalize_map(source.sinks),
    sources: normalize_map(source.sources),
    streams: normalize_map(source.streams),
    devices: normalize_map(source.devices, normalize_device_entry),
  }
}

const map_errors = (errors, label, map) => {
  if (!is_object(map)) {
    errors.push(`${label} must be an object`)
    return
  }
  for (const [name, entry] of Object.entries(map)) {
    if (name.length === 0 || name.includes('\0')) errors.push(`${label} has an invalid name`)
    if (!is_object(entry)) {
      errors.push(`${label}.${name} must be an object`)
      continue
    }
    if (typeof entry.mute !== 'boolean') errors.push(`${label}.${name}.mute must be a boolean`)
    if (entry.volume !== null && !valid_cvolume(entry.volume)) {
      errors.push(`${label}.${name}.volume is invalid`)
    }
  }
}

const device_map_errors = (errors, map) => {
  if (!is_object(map)) {
    errors.push('devices must be an object')
    return
  }
  for (const [name, entry] of Object.entries(map)) {
    if (name.length === 0 || name.includes('\0')) errors.push('devices has an invalid name')
    if (!is_object(entry)) {
      errors.push(`devices.${name} must be an object`)
      continue
    }
    if (entry.profile !== null && entry.profile !== undefined &&
        (!Number.isInteger(entry.profile) || entry.profile < 0)) {
      errors.push(`devices.${name}.profile is invalid`)
    }
    if (!is_object(entry.ports)) {
      errors.push(`devices.${name}.ports must be an object`)
      continue
    }
    for (const key of ['input', 'output']) {
      const value = entry.ports[key]
      if (value !== null && value !== undefined && typeof value !== 'string') {
        errors.push(`devices.${name}.ports.${key} is invalid`)
      }
    }
  }
}

const state_errors = (record) => {
  const errors = []
  if (record.version !== STATE_VERSION) errors.push(`version must be ${STATE_VERSION}`)
  if (typeof record.default_sink !== 'string') errors.push('default_sink must be a string')
  if (typeof record.default_source !== 'string') errors.push('default_source must be a string')
  map_errors(errors, 'sinks', record.sinks)
  map_errors(errors, 'sources', record.sources)
  map_errors(errors, 'streams', record.streams)
  device_map_errors(errors, record.devices)
  return errors
}

export const validate_state = (raw = {}) => {
  if (!is_object(raw)) return { ok: false, errors: ['audio state must be an object'] }
  const state = normalize_state(raw)
  const errors = state_errors(state)
  return errors.length > 0 ? { ok: false, errors } : { ok: true, state }
}

export const parse_state = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['state text must be a string'] }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ok: false, errors: [`invalid state JSON: ${error.message}`] }
  }
  return validate_state(parsed)
}

export const serialize_state = (raw = {}) => {
  const checked = validate_state(raw)
  if (!checked.ok) return checked
  return { ok: true, text: `${JSON.stringify(checked.state)}\n`, state: checked.state }
}

const trim_root = (root) => String(root).replace(/\/+$/, '') || '/'
export const state_path = (root) => {
  const base = trim_root(root)
  return base === '/' ? `/${STATE_FILE}` : `${base}/${STATE_FILE}`
}

export const load_state = async (path, io = {}) => {
  const given = is_object(io) ? io : {}
  const backend = { ...DEFAULT_IO, ...given }
  const probe = typeof given.stat === 'function' ? given.stat : typeof given.readFile === 'function' ? null : stat
  if (probe !== null) {
    const info = await Promise.resolve().then(() => probe(path)).catch(the_null)
    if (info === null || info === undefined) return { ok: true, state: empty_state(), missing: true }
    if (info.is_dir === true) return { ok: false, errors: [`${path} is a directory`] }
  }
  const text = await Promise.resolve().then(() => backend.readFile(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  const content = typeof text === 'string' ? text : DECODER.decode(text)
  return parse_state(content)
}

const random_suffix = () => {
  const bytes = new Uint8Array(6)
  globalThis.crypto.getRandomValues(bytes)
  return [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')
}

const parent_of = (path) => {
  const cut = path.lastIndexOf('/')
  if (cut < 0) return ''
  return cut === 0 ? '/' : path.slice(0, cut)
}

export const save_state = async (path, raw = {}, io = {}) => {
  const checked = validate_state(raw)
  if (!checked.ok) return checked
  const backend = { ...DEFAULT_IO, ...(is_object(io) ? io : {}) }
  const suffix = typeof io.suffix === 'function' ? io.suffix() : io.suffix ?? random_suffix()
  const temporary = `${path}.tmp-${suffix}`
  const parent = parent_of(path)
  if (parent !== '') await Promise.resolve().then(() => backend.mkdir(parent)).catch(the_error)
  const text = `${JSON.stringify(checked.state)}\n`
  const written = await Promise.resolve().then(() => backend.writeFile(temporary, text)).catch(the_error)
  if (written instanceof Error) {
    await Promise.resolve().then(() => backend.remove(temporary)).catch(the_error)
    return { ok: false, errors: [`cannot write ${temporary}: ${written.message}`] }
  }
  const moved = await Promise.resolve().then(() => backend.rename(temporary, path)).catch(the_error)
  if (moved instanceof Error) {
    await Promise.resolve().then(() => backend.remove(temporary)).catch(the_error)
    return { ok: false, errors: [`cannot replace ${path}: ${moved.message}`] }
  }
  return { ok: true, path, state: checked.state }
}
