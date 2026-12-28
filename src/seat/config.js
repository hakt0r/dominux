import { readFile } from 'rt:io'
import { DEFAULT_PROFILE, normalize_config, validate_config } from './model.js'

export const DEFAULT_CONFIG_PATH = '/etc/dominux/seats.json'
export const DEFAULT_SEAT_ID = 'seat0'

const the_error = (error) => error

const is_missing = (error) => {
  if (error?.code === 'ENOENT') return true
  return /ENOENT|no such file/i.test(error?.message ?? '')
}

export const default_config = () =>
  normalize_config({ seats: { [DEFAULT_SEAT_ID]: { profile: DEFAULT_PROFILE } } })

const parse_json = (text) => {
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch (error) {
    return { ok: false, errors: [`invalid seats JSON: ${error.message}`] }
  }
}

export const parse_config = (text) => {
  if (typeof text !== 'string') return { ok: false, errors: ['seats config text must be a string'] }
  const parsed = parse_json(text)
  if (!parsed.ok) return parsed
  return validate_config(parsed.value)
}

export const load_config = async (path = DEFAULT_CONFIG_PATH, io = {}) => {
  const read = io.read ?? readFile
  const text = await Promise.resolve().then(() => read(path, { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) {
    if (is_missing(text)) {
      return { ok: true, defaulted: true, path, config: default_config() }
    }
    return { ok: false, errors: [`cannot read ${path}: ${text.message}`] }
  }
  const parsed = parse_config(text)
  if (!parsed.ok) return parsed
  return { ok: true, defaulted: false, path, config: parsed.config }
}
