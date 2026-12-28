import { readFile, stat } from 'rt:io'
import { attempt, the_error } from '../async.js'
export const SYSTEM_HINT =
  'run the coordinator as root or install the system units: sudo dominux subsystem install --scope=system'
export const SETPRIV_HINT = 'install util-linux (setpriv) or use the systemd units'
const SETPRIV_PATHS = Object.freeze(['/usr/bin/setpriv', '/bin/setpriv', '/usr/sbin/setpriv', '/sbin/setpriv'])
const CAPABILITY_NAMES = [
  'CAP_CHOWN',
  'CAP_DAC_OVERRIDE',
  'CAP_DAC_READ_SEARCH',
  'CAP_FOWNER',
  'CAP_FSETID',
  'CAP_KILL',
  'CAP_SETGID',
  'CAP_SETUID',
  'CAP_SETPCAP',
  'CAP_LINUX_IMMUTABLE',
  'CAP_NET_BIND_SERVICE',
  'CAP_NET_BROADCAST',
  'CAP_NET_ADMIN',
  'CAP_NET_RAW',
  'CAP_IPC_LOCK',
  'CAP_IPC_OWNER',
  'CAP_SYS_MODULE',
  'CAP_SYS_RAWIO',
  'CAP_SYS_CHROOT',
  'CAP_SYS_PTRACE',
  'CAP_SYS_PACCT',
  'CAP_SYS_ADMIN',
  'CAP_SYS_BOOT',
  'CAP_SYS_NICE',
  'CAP_SYS_RESOURCE',
  'CAP_SYS_TIME',
  'CAP_SYS_TTY_CONFIG',
  'CAP_MKNOD',
  'CAP_LEASE',
  'CAP_AUDIT_WRITE',
  'CAP_AUDIT_CONTROL',
  'CAP_SETFCAP',
  'CAP_MAC_OVERRIDE',
  'CAP_MAC_ADMIN',
  'CAP_SYSLOG',
  'CAP_WAKE_ALARM',
  'CAP_BLOCK_SUSPEND',
  'CAP_AUDIT_READ',
  'CAP_PERFMON',
  'CAP_BPF',
  'CAP_CHECKPOINT_RESTORE',
]
export const CAPABILITY_NUMBERS = Object.freeze(Object.fromEntries(CAPABILITY_NAMES.map((name, bit) => [name, bit])))
const hex_mask = (value) => {
  const text = String(value ?? '0').replace(/^0x/i, '')
  return /^[0-9a-f]+$/i.test(text) ? BigInt(`0x${text}`) : 0n
}
export const capabilities_of_mask = (value) => {
  const mask = typeof value === 'bigint' ? value : hex_mask(value)
  return Object.entries(CAPABILITY_NUMBERS).filter(([, bit]) => ((mask >> BigInt(bit)) & 1n) === 1n).map(([name]) =>
    name
  )
}
const first_number = (value) => {
  const parsed = Number.parseInt(String(value ?? '').split(/\s+/)[0], 10)
  return Number.isFinite(parsed) ? parsed : null
}
export const parse_proc_status = (text) => {
  const fields = new Map()
  for (const line of String(text ?? '').split('\n')) {
    const index = line.indexOf(':')
    if (index > 0) fields.set(line.slice(0, index), line.slice(index + 1).trim())
  }
  const cap_eff = fields.get('CapEff') ?? null
  return {
    uid: first_number(fields.get('Uid')),
    gid: first_number(fields.get('Gid')),
    cap_eff,
    cap_bnd: fields.get('CapBnd') ?? null,
    capabilities: cap_eff === null ? [] : capabilities_of_mask(cap_eff),
  }
}
const normalize_identity = (value) => {
  const source = value !== null && typeof value === 'object' ? value : {}
  const from_mask = source.cap_eff !== undefined && source.cap_eff !== null ? capabilities_of_mask(source.cap_eff) : []
  return {
    uid: source.uid ?? null,
    gid: source.gid ?? null,
    cap_eff: source.cap_eff ?? null,
    cap_bnd: source.cap_bnd ?? null,
    capabilities: Array.isArray(source.capabilities) ? [...source.capabilities] : from_mask,
  }
}

export const current_identity = async (options = {}) => {
  if (options.identity !== undefined && options.identity !== null) return normalize_identity(options.identity)
  const read = options.readFile ?? readFile, text = await attempt(() => read('/proc/self/status', { encoding: 'utf8' }))
  if (text instanceof Error) return normalize_identity({ uid: options.uid ?? null, gid: options.gid ?? null })
  return normalize_identity(parse_proc_status(text))
}
export const has_capability = (identity, name) => {
  const value = normalize_identity(identity)
  if (value.capabilities.includes(name)) return true
  const bit = CAPABILITY_NUMBERS[name]
  if (bit === undefined || value.cap_eff === null) return false
  return ((hex_mask(value.cap_eff) >> BigInt(bit)) & 1n) === 1n
}
export const effective_capabilities = (identity) => normalize_identity(identity).capabilities
export const validate_privileges = (definition) => {
  const source = definition ?? {}, errors = []
  if ((source.scope ?? 'session') !== 'system') {
    if (source.user !== undefined && source.user !== null) {
      errors.push({ field: 'user', message: 'only allowed for system scope' })
    }
    if (source.group !== undefined && source.group !== null) {
      errors.push({ field: 'group', message: 'only allowed for system scope' })
    }
    if (Array.isArray(source.groups) && source.groups.length > 0) {
      errors.push({ field: 'groups', message: 'only allowed for system scope' })
    }
    if (Array.isArray(source.capabilities) && source.capabilities.length > 0) {
      errors.push({ field: 'capabilities', message: 'only allowed for system scope' })
    }
  }
  return { ok: errors.length === 0, errors }
}
const system_privileges_required = (definition) => {
  const source = definition ?? {}
  if (source.scope !== 'system') return false
  if (source.user !== undefined && source.user !== null) return true
  if (source.group !== undefined && source.group !== null) return true
  if (Array.isArray(source.groups) && source.groups.length > 0) return true
  return Array.isArray(source.capabilities) && source.capabilities.length > 0
}
const exists = async (path, stat_fn) => {
  const result = await attempt(() => stat_fn(path))
  return !(result instanceof Error) && result !== null && result !== undefined
}
export const find_setpriv = async (options = {}) => {
  if (typeof options.setpriv === 'string' && options.setpriv !== '') return options.setpriv
  if (options.setpriv === true || options.has_setpriv === true) return 'setpriv'
  if (options.has_setpriv === false) return null
  if (typeof options.which === 'function') {
    const found = await attempt(() => options.which('setpriv'))
    return typeof found === 'string' && found !== '' ? found : null
  }
  const stat_fn = options.stat ?? stat
  for (const path of SETPRIV_PATHS) if (await exists(path, stat_fn)) return path
  return null
}
export const check_system_privileges = async (definition, options = {}) => {
  const validation = validate_privileges(definition)
  if (!validation.ok) {
    return { ok: false, code: 'config-invalid', message: 'invalid service privileges', errors: validation.errors }
  }
  if ((definition?.scope ?? 'session') !== 'system') return { ok: true, setpriv: null }
  const identity = await current_identity(options)
  if (identity.uid !== 0) {
    return { ok: false, code: 'needs-root', message: 'system service needs root', hint: SYSTEM_HINT }
  }
  if (!system_privileges_required(definition)) return { ok: true, setpriv: null }
  const setpriv = await find_setpriv(options)
  if (setpriv === null) {
    return { ok: false, code: 'permission-denied', message: 'setpriv is missing', hint: SETPRIV_HINT }
  }
  return { ok: true, setpriv }
}
const cap_name = (value) => String(value).replace(/^CAP_/i, '').toLowerCase()
export const build_setpriv_argv = (definition, argv = [], options = {}) => {
  const source = definition ?? {}, base = argv.map(String)
  if (source.scope !== 'system') return base
  const flags = []
  if (source.user !== undefined && source.user !== null) flags.push(`--reuid=${source.user}`)
  if (source.group !== undefined && source.group !== null) flags.push(`--regid=${source.group}`)
  const groups = Array.isArray(source.groups) ? source.groups : []
  if (groups.length > 0) flags.push(`--groups=${groups.join(',')}`)
  else if (flags.length > 0) flags.push('--clear-groups')
  const capabilities = Array.isArray(source.capabilities) ? source.capabilities : []
  if (capabilities.length > 0) {
    const list = capabilities.map(cap_name).join(',')
    flags.push(`--inh-caps=+${list}`, `--ambient-caps=+${list}`, `--bounding-set=+${list}`)
  }
  return flags.length === 0 ? base : [options.setpriv ?? 'setpriv', ...flags, ...base]
}
export const prepare_system_spawn = async (definition, argv, options = {}) => {
  const base = argv.map(String)
  if ((definition?.scope ?? 'session') !== 'system') return { ok: true, argv: base, applied: false }
  const checked = await check_system_privileges(definition, options)
  if (!checked.ok) return checked
  const built = build_setpriv_argv(definition, base, { setpriv: checked.setpriv ?? options.setpriv })
  return { ok: true, argv: built, applied: built.length !== base.length || built[0] !== base[0] }
}
