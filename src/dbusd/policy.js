import { readDir, readFile, stat } from 'rt:io'
import { validate_bus_namespace, validate_bus_name, validate_interface_name, validate_member_name, validate_well_known_name } from '../dbus/validate.js'
import { DRIVER_NAME } from './errors.js'

export const POLICY_VERSION = 1
export const DEFAULT_POLICY_DIR = '/etc/dominux/bus.d'

const the_error = (error) => error
const noop = () => {}

const RULE_KEYS = Object.freeze([
  'effect',
  'user',
  'group',
  'own',
  'ownPrefix',
  'sendDestination',
  'sendDestinationPrefix',
  'sendInterface',
  'sendMember',
  'sendType',
  'receiveType',
  'eavesdrop',
])

const ACTION_FIELDS = Object.freeze({
  own: ['own', 'ownPrefix'],
  send: ['sendDestination', 'sendDestinationPrefix', 'sendInterface', 'sendMember', 'sendType'],
  receive: ['receiveType'],
  eavesdrop: ['eavesdrop'],
  monitor: ['eavesdrop'],
  privileged: [],
})

const ALL_ACTION_FIELDS = Object.freeze([
  'own',
  'ownPrefix',
  'sendDestination',
  'sendDestinationPrefix',
  'sendInterface',
  'sendMember',
  'sendType',
  'receiveType',
  'eavesdrop',
])

const SIGNAL_TYPES = new Set(['method_call', 'method_return', 'error', 'signal'])
const RULE_KEY_SET = new Set(RULE_KEYS)
const WILDCARD = '*'

const invalid = (message) => new Error(`dbusd policy: ${message}`)

const is_object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const check_string_field = (rule, key, check) => {
  if (rule[key] === undefined) return null
  const value = rule[key]
  if (typeof value !== 'string' || value === '') return invalid(`${key} must be a non-empty string`)
  if (value === WILDCARD) return null
  return check(value)
}

const check_pattern_interface = (value) => {
  const replaced = value.replace(/\*/g, 'X')
  const error = validate_interface_name(replaced)
  return error instanceof Error ? invalid(`sendInterface ${JSON.stringify(value)} is invalid`) : null
}

const check_pattern_member = (value) => {
  const replaced = value.replace(/\*/g, 'X')
  const error = validate_member_name(replaced)
  return error instanceof Error ? invalid(`sendMember ${JSON.stringify(value)} is invalid`) : null
}

const check_type = (value) =>
  SIGNAL_TYPES.has(value) ? null : invalid(`sendType/receiveType ${JSON.stringify(value)} is invalid`)

const check_name = (value) => {
  const error = validate_well_known_name(value)
  return error instanceof Error ? invalid(error.message) : null
}

const check_destination = (value) => {
  const error = validate_bus_name(value)
  return error instanceof Error ? invalid(error.message) : null
}

const check_prefix = (value) => {
  const error = validate_bus_namespace(value)
  return error instanceof Error ? invalid(error.message) : null
}

const validate_rule = (raw, index) => {
  if (!is_object(raw)) return invalid(`rule ${index} must be an object`)
  for (const key of Object.keys(raw)) {
    if (!RULE_KEY_SET.has(key)) return invalid(`rule ${index} has unsupported field ${JSON.stringify(key)}`)
  }
  if (raw.effect !== 'allow' && raw.effect !== 'deny') return invalid(`rule ${index} has invalid effect`)
  for (const key of ['user', 'group']) {
    if (raw[key] === undefined) continue
    if (typeof raw[key] !== 'string' || raw[key] === '') return invalid(`rule ${index} field ${key} must be a string`)
  }
  if (raw.eavesdrop !== undefined && typeof raw.eavesdrop !== 'boolean') {
    return invalid(`rule ${index} field eavesdrop must be a boolean`)
  }
  const checks = [
    check_string_field(raw, 'own', check_name),
    check_string_field(raw, 'ownPrefix', check_prefix),
    check_string_field(raw, 'sendDestination', check_destination),
    check_string_field(raw, 'sendDestinationPrefix', check_prefix),
    check_string_field(raw, 'sendInterface', check_pattern_interface),
    check_string_field(raw, 'sendMember', check_pattern_member),
    check_string_field(raw, 'sendType', check_type),
    check_string_field(raw, 'receiveType', check_type),
  ]
  const failed = checks.find((item) => item instanceof Error)
  return failed ?? null
}

export const parse_policy_document = (text, path = '') => {
  let doc
  try {
    doc = JSON.parse(String(text))
  } catch (error) {
    return { ok: false, error: invalid(`${path}: invalid JSON: ${error.message}`) }
  }
  if (!is_object(doc)) return { ok: false, error: invalid(`${path}: policy must be an object`) }
  if (doc.version !== POLICY_VERSION) return { ok: false, error: invalid(`${path}: unsupported policy version ${doc.version}`) }
  if (!Array.isArray(doc.rules)) return { ok: false, error: invalid(`${path}: rules must be an array`) }
  const extra = Object.keys(doc).find((key) => key !== 'version' && key !== 'rules')
  if (extra !== undefined) return { ok: false, error: invalid(`${path}: unsupported field ${JSON.stringify(extra)}`) }
  for (const [index, raw] of doc.rules.entries()) {
    const error = validate_rule(raw, index)
    if (error instanceof Error) return { ok: false, error: invalid(`${path}: ${error.message}`) }
  }
  return { ok: true, rules: doc.rules }
}

const check_file_permissions = async (path, stat_fn) => {
  const info = await Promise.resolve().then(() => stat_fn(path)).catch(the_error)
  if (info instanceof Error) return invalid(`${path}: cannot stat: ${info.message}`)
  if (info.is_symlink === true) return invalid(`${path}: symlinks are not allowed`)
  if (info.is_file !== true) return invalid(`${path}: not a regular file`)
  if ((Number(info.mode ?? 0) & 0o022) !== 0) return invalid(`${path}: group/world writable`)
  return null
}

const load_dir = async (options) => {
  const dir = options.dir ?? DEFAULT_POLICY_DIR
  const read_dir = options.readDir ?? readDir
  const read_file = options.readFile ?? readFile
  const stat_fn = options.stat ?? stat
  const entries = await Promise.resolve().then(() => read_dir(dir)).catch(the_error)
  if (entries instanceof Error) return { ok: true, rules: [] } 
  const files = entries
    .map((entry) => (typeof entry === 'string' ? entry : entry?.name))
    .filter((name) => typeof name === 'string' && name.endsWith('.json'))
    .sort()
  const rules = []
  for (const name of files) {
    const path = `${dir}/${name}`
    if (options.enforce_permissions === true) {
      const permission_error = await check_file_permissions(path, stat_fn)
      if (permission_error instanceof Error) return { ok: false, error: permission_error }
    }
    const text = await Promise.resolve().then(() => read_file(path, { encoding: 'utf8' })).catch(the_error)
    if (text instanceof Error) return { ok: false, error: invalid(`${path}: cannot read: ${text.message}`) }
    const parsed = parse_policy_document(text, path)
    if (parsed.ok !== true) return parsed
    rules.push(...parsed.rules)
  }
  return { ok: true, rules }
}

const wildcard_regex = (pattern) => {
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${escaped.join('.*')}$`)
}

export const glob_match = (pattern, value) => {
  if (typeof pattern !== 'string' || typeof value !== 'string') return false
  if (!pattern.includes('*')) return pattern === value
  return wildcard_regex(pattern).test(value)
}

const name_prefix = (value, prefix) => {
  if (typeof value !== 'string' || typeof prefix !== 'string') return false
  if (prefix === WILDCARD) return true
  if (value === prefix) return true
  return prefix.endsWith('.') ? value.startsWith(prefix) : value.startsWith(`${prefix}.`)
}

const FIELD_HAS_WILDCARD = /[*]/

const score_rule = (rule) => {
  let score = 0
  for (const key of RULE_KEYS) {
    if (key === 'effect') continue
    const value = rule[key]
    if (value === undefined) continue
    if (key === 'ownPrefix' || key === 'sendDestinationPrefix') {
      score += value === WILDCARD ? 1 : 2
      continue
    }
    if (typeof value === 'string' && FIELD_HAS_WILDCARD.test(value)) {
      score += 1
      continue
    }
    score += 3
  }
  return score
}

const rule_applies = (rule, kind) => {
  const has_action = ALL_ACTION_FIELDS.some((field) => rule[field] !== undefined)
  if (!has_action) return true
  return (ACTION_FIELDS[kind] ?? []).some((field) => rule[field] !== undefined)
}

const identity_names = (id, mapping, root_name) => {
  const names = []
  if (Number.isInteger(id)) {
    names.push(String(id))
    if (id === 0) names.push(root_name)
  }
  if (mapping instanceof Map) {
    const mapped = mapping.get(id)
    if (mapped !== undefined) names.push(...(Array.isArray(mapped) ? mapped : [mapped]))
  } else if (mapping !== null && typeof mapping === 'object' && mapping[id] !== undefined) {
    const mapped = mapping[id]
    names.push(...(Array.isArray(mapped) ? mapped : [mapped]))
  }
  return names
}

const rule_matches = (rule, kind, names, context) => {
  if (rule.user !== undefined && rule.user !== WILDCARD && !names.users.includes(rule.user)) return false
  if (rule.group !== undefined && rule.group !== WILDCARD && !names.groups.includes(rule.group)) return false
  if (kind === 'own') {
    if (rule.own !== undefined && !glob_match(rule.own, context.name)) return false
    if (rule.ownPrefix !== undefined && !name_prefix(context.name, rule.ownPrefix)) return false
    return true
  }
  if (kind === 'send') {
    const destination = context.destination ?? ''
    if (rule.sendDestination !== undefined && !glob_match(rule.sendDestination, destination)) return false
    if (rule.sendDestinationPrefix !== undefined && !name_prefix(destination, rule.sendDestinationPrefix)) return false
    if (rule.sendInterface !== undefined && !glob_match(rule.sendInterface, context.interface ?? '')) return false
    if (rule.sendMember !== undefined && !glob_match(rule.sendMember, context.member ?? '')) return false
    if (rule.sendType !== undefined && !glob_match(rule.sendType, context.type ?? '')) return false
    return true
  }
  if (kind === 'receive') {
    if (rule.receiveType !== undefined && !glob_match(rule.receiveType, context.type ?? '')) return false
    return true
  }
  if (kind === 'eavesdrop' || kind === 'monitor') {
    if (rule.eavesdrop !== undefined && rule.eavesdrop !== context.eavesdrop) return false
    return true
  }
  return true
}

const best_rule = (rules, kind, names, context) => {
  let best = null
  for (const rule of rules) {
    if (!rule_applies(rule, kind)) continue
    if (!rule_matches(rule, kind, names, context)) continue
    const score = score_rule(rule)
    if (best === null) {
      best = { rule, score }
      continue
    }
    if (score > best.score) {
      best = { rule, score }
      continue
    }
    if (score === best.score && rule.effect === 'deny' && best.rule.effect !== 'deny') best = { rule, score }
  }
  return best
}

const builtin_allow = (kind, uid, context) => {
  if (kind === 'own') return uid === 0
  if (kind === 'send') {
    if (context.destination === DRIVER_NAME) return true
    if (context.type !== 'method_call') return true
    return context.known_service === true
  }
  if (kind === 'receive' || kind === 'start') return true
  if (kind === 'eavesdrop' || kind === 'monitor' || kind === 'privileged') return uid === 0
  return false
}

export const create_policy = (options = {}) => {
  const scope = options.scope === 'system' ? 'system' : 'session'
  const dir = options.dir ?? DEFAULT_POLICY_DIR
  const log = typeof options.log === 'function' ? options.log : noop
  const state = { rules: [], errors: [], loaded: scope !== 'system' }
  const user_map = options.users ?? options.identity?.users ?? null
  const group_map = options.groups ?? options.identity?.groups ?? null

  const names_for = (conn) => ({
    users: identity_names(conn?.peer?.uid, user_map, 'root'),
    groups: identity_names(conn?.peer?.gid, group_map, 'root'),
  })

  const evaluate = (kind, conn, context = {}) => {
    if (scope !== 'system') return true
    const names = names_for(conn)
    const found = best_rule(state.rules, kind, names, context)
    if (found !== null) return found.rule.effect === 'allow'
    return builtin_allow(kind, conn?.peer?.uid ?? null, context)
  }

  const reload = async () => {
    if (scope !== 'system') {
      state.loaded = true
      state.errors = []
      return null
    }
    const result = await load_dir({
      dir,
      readDir: options.readDir,
      readFile: options.readFile,
      stat: options.stat,
      enforce_permissions: options.enforce_permissions === true,
    })
    if (result.ok !== true) {
      state.errors = [result.error]
      log('system policy rejected; keeping previous rules', { error: result.error.message })
      return result.error
    }
    state.rules = result.rules
    state.errors = []
    state.loaded = true
    return null
  }

  return {
    scope,
    dir,
    reload,
    get rules() {
      return state.rules
    },
    get errors() {
      return state.errors
    },
    get loaded() {
      return state.loaded
    },
    allow_own: (conn, name) => evaluate('own', conn, { name }),
    allow_send: (conn, message, context = {}) =>
      evaluate('send', conn, {
        type: message?.type ?? null,
        destination: message?.fields?.destination ?? null,
        interface: message?.fields?.interface ?? null,
        member: message?.fields?.member ?? null,
        known_service: context.known_service === true,
      }),
    allow_receive: (conn, message) => evaluate('receive', conn, { type: message?.type ?? null }),
    allow_eavesdrop: (conn) => evaluate('eavesdrop', conn, { eavesdrop: true }),
    allow_monitor: (conn) => evaluate('monitor', conn, { eavesdrop: true }),
    allow_update_environment: (conn) => evaluate('privileged', conn, {}),
    allow_reload: (conn) => evaluate('privileged', conn, {}),
    allow_start_service: (conn, name) => evaluate('start', conn, { name }),
  }
}
