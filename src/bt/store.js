import { chmod, mkdir, readDir, readFile, remove, rename, stat, writeFile } from 'rt:io'
import { MGMT_EV } from './mgmt/events.js'

export const DIR_MODE = 0o700
export const FILE_MODE = 0o600
export const SETTINGS_FILE = 'settings.json'
export const KEYS_FILE = 'keys.json'
export const DEVICES_DIR = 'devices'
export const ADDRESS_PATTERN = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i

export const DEFAULT_SETTINGS = Object.freeze({
  powered: false, connectable: true, discoverable: false, bondable: true, pairable: true,
  ssp: true, secure_conn: true, le: true, bredr: true, local_name: '',
  device_class: 0, discoverable_timeout: 180, pairable_timeout: 0,
})

const DEFAULT_IO = Object.freeze({ chmod, mkdir, readDir, readFile, remove, rename, stat, writeFile })
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const the_null = () => null
const the_error = (error) => error
const the_true = () => true
const noop = () => {}

const BOOLEAN_DEVICE_FIELDS = ['trusted', 'paired', 'blocked', 'connected', 'legacy_pairing', 'services_resolved']
const STRING_DEVICE_FIELDS = ['name', 'alias', 'icon']
const NUMBER_DEVICE_FIELDS = ['class', 'appearance', 'rssi', 'tx_power', 'last_seen']
const BOOLEAN_SETTINGS_FIELDS = ['powered', 'connectable', 'discoverable', 'bondable', 'pairable', 'ssp', 'secure_conn', 'le', 'bredr']
const STRING_SETTINGS_FIELDS = ['local_name', 'alias']
const NUMBER_SETTINGS_FIELDS = ['device_class', 'discoverable_timeout', 'pairable_timeout']
const KEY_COLLECTIONS = Object.freeze(['link_keys', 'long_term_keys', 'irks', 'csrks'])
const KEY_EVENT_KIND = Object.freeze({
  [MGMT_EV.NEW_LINK_KEY]: 'link_keys',
  [MGMT_EV.NEW_LONG_TERM_KEY]: 'long_term_keys',
  [MGMT_EV.NEW_IRK]: 'irks',
  [MGMT_EV.NEW_CSRK]: 'csrks',
})

const is_plain_object = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array)
const is_byte = (value) => Number.isInteger(value) && value >= 0 && value <= 0xff
const is_finite = (value) => typeof value === 'number' && Number.isFinite(value)
const hex_of = (bytes) => [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('')

export const normalize_address = (address) => {
  if (typeof address !== 'string') return null
  const text = address.trim().toUpperCase()
  return ADDRESS_PATTERN.test(text) ? text : null
}

const trim_root = (root) => String(root).replace(/\/+$/, '') || '/'

export const settings_path = (root) => `${trim_root(root)}/${SETTINGS_FILE}`
export const keys_path = (root) => `${trim_root(root)}/${KEYS_FILE}`
export const devices_path = (root) => `${trim_root(root)}/${DEVICES_DIR}`

export const device_path = (root, address) => {
  const normalized = normalize_address(address)
  return normalized === null ? null : `${devices_path(root)}/${normalized}.json`
}

export const default_settings = () => ({ ...DEFAULT_SETTINGS })

const check_fields = (value, flags, texts, numbers, scope) => {
  for (const field of flags) {
    if (value[field] !== undefined && typeof value[field] !== 'boolean') {
      return new Error(`bt store: ${scope}.${field} must be a boolean`)
    }
  }
  for (const field of texts) {
    if (value[field] !== undefined && typeof value[field] !== 'string') {
      return new Error(`bt store: ${scope}.${field} must be a string`)
    }
  }
  for (const field of numbers) {
    if (value[field] !== undefined && !is_finite(value[field])) {
      return new Error(`bt store: ${scope}.${field} must be a finite number`)
    }
  }
  return null
}

export const validate_settings = (value) => {
  if (!is_plain_object(value)) return new Error('bt store: settings must be an object')
  const failure = check_fields(value, BOOLEAN_SETTINGS_FIELDS, STRING_SETTINGS_FIELDS, NUMBER_SETTINGS_FIELDS, 'settings')
  return failure ?? { ...value }
}

export const validate_device = (value) => {
  if (!is_plain_object(value)) return new Error('bt store: device must be an object')
  const address = normalize_address(value.address)
  if (address === null) return new Error('bt store: device.address is invalid')
  const failure = check_fields(value, BOOLEAN_DEVICE_FIELDS, STRING_DEVICE_FIELDS, NUMBER_DEVICE_FIELDS, 'device')
  if (failure !== null) return failure
  if (value.address_type !== undefined && !(Number.isInteger(value.address_type) && value.address_type >= 0 && value.address_type <= 2)) {
    return new Error('bt store: device.address_type is invalid')
  }
  if (value.uuids !== undefined && (!Array.isArray(value.uuids) || value.uuids.some((entry) => typeof entry !== 'string'))) {
    return new Error('bt store: device.uuids must be a list of strings')
  }
  return { ...value, address }
}

const key_hex = (value) => {
  if (value instanceof Uint8Array) return value.length === 16 ? hex_of(value) : new Error('bt store: key must be 16 bytes')
  if (typeof value === 'string' && /^[0-9a-f]{32}$/i.test(value)) return value.toLowerCase()
  return new Error('bt store: key must be 16 bytes of hex or a Uint8Array')
}

const normalize_rand = (value) => {
  if (typeof value === 'string' && /^[0-9a-f]{16}$/i.test(value)) return value.toLowerCase()
  if (typeof value === 'bigint') {
    return value >= 0n && value <= 0xffffffffffffffffn ? value.toString(16).padStart(16, '0') : new Error('bt store: rand out of range')
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value).toString(16).padStart(16, '0')
  }
  return new Error('bt store: long_term_key.rand is invalid')
}

const address_type_of = (value) => {
  const type = value ?? 0
  return Number.isInteger(type) && type >= 0 && type <= 2 ? type : new Error('bt store: address_type is invalid')
}

const key_base = (entry, scope) => {
  if (!is_plain_object(entry)) return new Error(`bt store: ${scope} entry must be an object`)
  const address = normalize_address(entry.address)
  if (address === null) return new Error(`bt store: ${scope} address is invalid`)
  const address_type = address_type_of(entry.address_type)
  return address_type instanceof Error ? address_type : { address, address_type }
}

const validate_link_key = (entry) => {
  const base = key_base(entry, 'link_keys')
  if (base instanceof Error) return base
  const type = entry.type ?? 0
  const pin_len = entry.pin_len ?? 0
  if (!is_byte(type) || !is_byte(pin_len)) return new Error('bt store: link key fields are invalid')
  const key = key_hex(entry.key)
  if (key instanceof Error) return key
  return { ...base, type, key, pin_len }
}

const validate_long_term_key = (entry) => {
  const base = key_base(entry, 'long_term_keys')
  if (base instanceof Error) return base
  const type = entry.type ?? 0
  const initiator = entry.initiator ?? 0
  const enc_size = entry.enc_size ?? 16
  if (!is_byte(type) || !is_byte(initiator) || !is_byte(enc_size)) {
    return new Error('bt store: long term key fields are invalid')
  }
  const ediv = entry.ediv ?? 0
  if (!Number.isInteger(ediv) || ediv < 0 || ediv > 0xffff) return new Error('bt store: long term key ediv is invalid')
  const rand = normalize_rand(entry.rand ?? 0n)
  if (rand instanceof Error) return rand
  const key = key_hex(entry.key)
  if (key instanceof Error) return key
  return { ...base, type, initiator, enc_size, ediv, rand, key }
}

const validate_irk = (entry) => {
  const base = key_base(entry, 'irks')
  if (base instanceof Error) return base
  const key = key_hex(entry.key)
  if (key instanceof Error) return key
  return { ...base, key }
}

const validate_csrk = (entry) => {
  const base = key_base(entry, 'csrks')
  if (base instanceof Error) return base
  const type = entry.type ?? 0
  if (!is_byte(type)) return new Error('bt store: csrk type is invalid')
  const key = key_hex(entry.key)
  if (key instanceof Error) return key
  return { ...base, type, key }
}

const KEY_VALIDATORS = Object.freeze({
  link_keys: validate_link_key,
  long_term_keys: validate_long_term_key,
  irks: validate_irk,
  csrks: validate_csrk,
})

export const empty_keys = () => ({
  version: 1,
  link_keys: [],
  long_term_keys: [],
  irks: [],
  csrks: [],
})

export const validate_keys = (value) => {
  if (!is_plain_object(value)) return new Error('bt store: keys must be an object')
  if (value.version !== undefined && value.version !== 1) return new Error('bt store: unsupported keys version')
  const keys = empty_keys()
  for (const kind of KEY_COLLECTIONS) {
    const list = value[kind] ?? []
    if (!Array.isArray(list)) return new Error(`bt store: keys.${kind} must be a list`)
    const validated = []
    for (const entry of list) {
      const next = KEY_VALIDATORS[kind](entry)
      if (next instanceof Error) return next
      validated.push(next)
    }
    keys[kind] = validated
  }
  return keys
}

const nonce = () => {
  const bytes = new Uint8Array(8)
  globalThis.crypto.getRandomValues(bytes)
  return hex_of(bytes)
}

const parse_json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return new Error('bt store: invalid JSON')
  }
}

const read_json = async (io, path) => {
  const info = await io.stat(path).catch(the_null)
  if (info === null) return null
  if (info.is_dir === true) return new Error(`bt store: ${path} is a directory`)
  const bytes = await io.readFile(path).catch(the_error)
  if (bytes instanceof Error) return bytes
  return parse_json(typeof bytes === 'string' ? bytes : DECODER.decode(bytes))
}

const ensure_dir = async (io, path) => {
  const info = await io.stat(path).catch(the_null)
  if (info !== null && info.is_dir !== true) return new Error(`bt store: ${path} is not a directory`)
  if (info === null) {
    const made = await io.mkdir(path).catch(the_error)
    if (made instanceof Error) {
      const retry = await io.stat(path).catch(the_null)
      if (retry === null || retry.is_dir !== true) return made
    }
  }
  const mode = await io.chmod(path, DIR_MODE).catch(the_error)
  return mode instanceof Error ? mode : true
}

const write_atomic = async (io, path, text) => {
  const temporary = `${path}.tmp-${nonce()}`
  const prepared = await io.writeFile(temporary, new Uint8Array(0)).catch(the_error)
  if (prepared instanceof Error) return prepared
  const mode = await io.chmod(temporary, FILE_MODE).catch(the_error)
  if (mode instanceof Error) {
    await io.remove(temporary).catch(noop)
    return mode
  }
  const written = await io.writeFile(temporary, ENCODER.encode(text)).catch(the_error)
  if (written instanceof Error) {
    await io.remove(temporary).catch(noop)
    return written
  }
  const moved = await io.rename(temporary, path).catch(the_error)
  if (moved instanceof Error) {
    await io.remove(temporary).catch(noop)
    return moved
  }
  return true
}

const serialized = (value) => `${JSON.stringify(value, null, 2)}\n`

const key_event_entry = (kind, event) => {
  if (kind === 'link_keys') return validate_link_key(event.key)
  if (kind === 'long_term_keys') return validate_long_term_key(event.key)
  if (kind === 'irks') return validate_irk(event.irk)
  return validate_csrk(event.key)
}

const same_key = (kind, left, right) => {
  if (left.address !== right.address || left.address_type !== right.address_type) return false
  if (kind === 'irks') return true
  if (left.type !== right.type) return false
  return kind === 'long_term_keys' ? left.initiator === right.initiator : true
}

const upsert_key = (kind, list, entry) => [
  ...list.filter((existing) => !same_key(kind, existing, entry)),
  entry,
]

export const create_store = ({ dir, io = DEFAULT_IO } = {}) => {
  if (typeof dir !== 'string' || dir === '') throw new Error('bt store: state directory is required')
  const root = trim_root(dir)

  const prepare = async (path) => {
    const root_dir = await ensure_dir(io, root)
    if (root_dir instanceof Error) return root_dir
    return path === root ? true : ensure_dir(io, path)
  }

  const load_settings = async () => {
    const parsed = await read_json(io, settings_path(root))
    if (parsed === null) return default_settings()
    if (parsed instanceof Error) return parsed
    return validate_settings(parsed)
  }

  const save_settings = async (settings) => {
    const validated = validate_settings(settings)
    if (validated instanceof Error) return validated
    const ready = await prepare(root)
    if (ready instanceof Error) return ready
    return write_atomic(io, settings_path(root), serialized(validated))
  }

  const load_device = async (address) => {
    const normalized = normalize_address(address)
    if (normalized === null) return new Error('bt store: device address is invalid')
    const parsed = await read_json(io, device_path(root, normalized))
    if (parsed === null) return null
    if (parsed instanceof Error) return parsed
    const device = validate_device(parsed)
    if (device instanceof Error) return device
    return device.address === normalized ? device : new Error('bt store: device address does not match its file')
  }

  const save_device = async (device) => {
    const validated = validate_device(device)
    if (validated instanceof Error) return validated
    const ready = await prepare(devices_path(root))
    if (ready instanceof Error) return ready
    return write_atomic(io, device_path(root, validated.address), serialized(validated))
  }

  const remove_device = async (address) => {
    const normalized = normalize_address(address)
    if (normalized === null) return new Error('bt store: device address is invalid')
    return io.remove(device_path(root, normalized)).then(the_true, the_error)
  }

  const list_devices = async () => {
    const info = await io.stat(devices_path(root)).catch(the_null)
    if (info === null) return []
    if (info.is_dir !== true) return new Error('bt store: devices path is not a directory')
    const entries = await Promise.resolve().then(() => io.readDir(devices_path(root))).catch(the_error)
    if (entries instanceof Error) return entries
    return entries
      .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
      .filter((name) => typeof name === 'string' && name.endsWith('.json'))
      .map((name) => normalize_address(name.slice(0, -5)))
      .filter((address) => address !== null)
      .sort()
  }

  const load_keys = async () => {
    const parsed = await read_json(io, keys_path(root))
    if (parsed === null) return empty_keys()
    if (parsed instanceof Error) return parsed
    return validate_keys(parsed)
  }

  const save_keys = async (keys) => {
    const validated = validate_keys(keys)
    if (validated instanceof Error) return validated
    const ready = await prepare(root)
    if (ready instanceof Error) return ready
    return write_atomic(io, keys_path(root), serialized(validated))
  }

  const apply_key_event = async (event) => {
    const kind = KEY_EVENT_KIND[event?.event]
    if (kind === undefined) return new Error('bt store: not a key event')
    if (event.store_hint !== true) return { stored: false, kind, keys: null }
    const keys = await load_keys()
    if (keys instanceof Error) return keys
    const entry = key_event_entry(kind, event)
    if (entry instanceof Error) return entry
    keys[kind] = upsert_key(kind, keys[kind], entry)
    const saved = await save_keys(keys)
    if (saved instanceof Error) return saved
    return { stored: true, kind, keys }
  }

  return {
    root,
    load_settings,
    save_settings,
    load_device,
    save_device,
    remove_device,
    list_devices,
    load_keys,
    save_keys,
    apply_key_event,
  }
}
