import { readDir, readFile, env as process_env } from 'rt:io'
import { validate_well_known_name } from '../dbus/validate.js'
import { DRIVER_NAME } from './errors.js'

const the_error = (error) => error
const noop = () => {}

export const SERVICE_SECTION = 'D-BUS Service'

const SECTION_LINE = /^\[(.+)\]$/
const COMMENT = /^[#;]/
const KNOWN_KEYS = new Set([
  'Name',
  'Exec',
  'User',
  'SystemdService',
  'AssumedAppArmorLabel',
  'X-Dominux-Service',
])

const ESCAPES = Object.freeze({ n: '\n', r: '\r', t: '\t' })

const push_token = (state) => {
  if (!state.current.has) return
  state.tokens.push(state.current.text)
  state.current = { text: '', has: false }
}

const append_char = (state, char) => {
  state.current.text += char
  state.current.has = true
}

const escape_next = (state, text, index) => {
  if (index + 1 >= text.length) return new Error('dbusd services: dangling escape in Exec')
  const next = text[index + 1]
  append_char(state, ESCAPES[next] ?? next)
  return index + 1
}

const step_quoted = (state, text, index) => {
  const char = text[index]
  if (char === state.quote) {
    state.quote = null
    return index
  }
  if (state.quote === '"' && char === '\\') return escape_next(state, text, index)
  append_char(state, char)
  return index
}

const step_char = (state, text, index) => {
  const char = text[index]
  if (state.quote !== null) return step_quoted(state, text, index)
  if (char === '\\') return escape_next(state, text, index)
  if (char === "'" || char === '"') {
    state.quote = char
    state.current.has = true
    return index
  }
  if (/\s/.test(char)) {
    push_token(state)
    return index
  }
  append_char(state, char)
  return index
}

export const tokenize_exec = (text) => {
  if (typeof text !== 'string' || text.includes('\0')) return new Error('dbusd services: Exec must be a string without NUL')
  const state = { tokens: [], current: { text: '', has: false }, quote: null }
  let index = 0
  while (index < text.length) {
    const next = step_char(state, text, index)
    if (next instanceof Error) return next
    index = next + 1
  }
  if (state.quote !== null) return new Error('dbusd services: unterminated quote in Exec')
  push_token(state)
  if (state.tokens.length === 0) return new Error('dbusd services: Exec is empty')
  return state.tokens
}

const parse_lines = (text) => {
  const entries = new Map()
  let section = null
  let found = false
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (line === '' || COMMENT.test(line)) continue
    const header = SECTION_LINE.exec(line)
    if (header !== null) {
      section = header[1].trim()
      if (section === SERVICE_SECTION) found = true
      continue
    }
    if (section !== SERVICE_SECTION) continue
    const equals = line.indexOf('=')
    if (equals <= 0) return new Error(`dbusd services: invalid line ${JSON.stringify(line)}`)
    const key = line.slice(0, equals).trim()
    const value = line.slice(equals + 1).trim()
    if (KNOWN_KEYS.has(key)) entries.set(key, value)
  }
  if (!found) return new Error('dbusd services: missing [D-BUS Service] section')
  return entries
}

export const parse_service_file = (text, path = '') => {
  if (typeof text !== 'string') return { ok: false, error: new Error(`${path}: service file must be text`) }
  const entries = parse_lines(text)
  if (entries instanceof Error) return { ok: false, error: new Error(`${path}: ${entries.message}`) }
  const name = entries.get('Name')
  if (typeof name !== 'string' || validate_well_known_name(name) instanceof Error || name === DRIVER_NAME) {
    return { ok: false, error: new Error(`${path}: invalid service Name ${JSON.stringify(name ?? null)}`) }
  }
  const exec = entries.get('Exec')
  if (typeof exec !== 'string' || exec === '') return { ok: false, error: new Error(`${path}: missing Exec`) }
  const argv = tokenize_exec(exec)
  if (argv instanceof Error) return { ok: false, error: new Error(`${path}: ${argv.message}`) }
  return {
    ok: true,
    service: {
      name,
      exec,
      argv,
      user: entries.get('User') ?? null,
      systemdService: entries.get('SystemdService') ?? null,
      assumedAppArmorLabel: entries.get('AssumedAppArmorLabel') ?? null,
      dominuxService: entries.get('X-Dominux-Service') ?? null,
      path,
    },
  }
}

const read_env = (env_map, key) => {
  if (env_map !== null && typeof env_map === 'object' && Object.hasOwn(env_map, key)) return env_map[key]
  return process_env(key)
}

export const default_service_dirs = (scope, env_map = {}) => {
  if (scope === 'system') return ['/usr/share/dbus-1/system-services', '/usr/local/share/dbus-1/system-services']
  const home = read_env(env_map, 'HOME') ?? '/'
  const data_home = read_env(env_map, 'XDG_DATA_HOME') || `${home}/.local/share`
  const data_dirs = read_env(env_map, 'XDG_DATA_DIRS') || '/usr/local/share:/usr/share'
  return [data_home, ...String(data_dirs).split(':').filter((entry) => entry !== '')]
    .map((dir) => `${dir}/dbus-1/services`)
}

export const load_service_files = async (options = {}) => {
  const scope = options.scope === 'system' ? 'system' : 'session'
  const dirs = Array.isArray(options.dirs) ? options.dirs : default_service_dirs(scope, options.env)
  const read_dir = options.readDir ?? readDir
  const read_file = options.readFile ?? readFile
  const services = new Map()
  const errors = []
  for (const dir of dirs) {
    const entries = await Promise.resolve().then(() => read_dir(dir)).catch(the_error)
    if (entries instanceof Error) continue
    const names = entries
      .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
      .filter((name) => typeof name === 'string' && name.endsWith('.service'))
      .sort()
    for (const name of names) {
      const path = `${dir}/${name}`
      const text = await Promise.resolve().then(() => read_file(path, { encoding: 'utf8' })).catch(the_error)
      if (text instanceof Error) {
        errors.push({ path, message: text.message })
        continue
      }
      const parsed = parse_service_file(text, path)
      if (parsed.ok !== true) {
        errors.push({ path, message: parsed.error.message })
        continue
      }
      if (services.has(parsed.service.name)) {
        errors.push({ path, message: `duplicate service name ${parsed.service.name}; keeping ${services.get(parsed.service.name).path}` })
        continue
      }
      services.set(parsed.service.name, parsed.service)
    }
  }
  return { services, errors }
}

export const create_service_registry = (options = {}) => {
  let services = new Map()
  let errors = []
  const log = typeof options.log === 'function' ? options.log : noop
  const report = () => {
    for (const entry of errors) log(`service file ignored: ${entry.message}`, { path: entry.path })
  }
  const reload = async () => {
    const loaded = await load_service_files(options)
    services = loaded.services
    errors = loaded.errors
    report()
    return errors.length === 0 ? null : new Error(errors.map((entry) => entry.message).join('; '))
  }
  return {
    reload,
    get services() {
      return services
    },
    get errors() {
      return errors
    },
    names: () => [...services.keys()].sort(),
    get: (name) => services.get(name) ?? null,
    has: (name) => services.has(name),
  }
}
