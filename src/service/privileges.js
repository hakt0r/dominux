import { readFile, stat } from 'rt:io'

const the_error = (error) => error

export const SYSTEM_HINT = 'run the coordinator as root or install the system units: sudo dominux subsystem install --scope=system'
export const SETPRIV_HINT = 'install util-linux (setpriv) or use the systemd units'
const SETPRIV_PATHS = Object.freeze(['/usr/bin/setpriv', '/bin/setpriv', '/usr/sbin/setpriv', '/sbin/setpriv'])

export const CAPABILITY_NUMBERS = Object.freeze({
  CAP_CHOWN: 0, CAP_DAC_OVERRIDE: 1, CAP_DAC_READ_SEARCH: 2, CAP_FOWNER: 3, CAP_FSETID: 4,
  CAP_KILL: 5, CAP_SETGID: 6, CAP_SETUID: 7, CAP_SETPCAP: 8, CAP_LINUX_IMMUTABLE: 9,
  CAP_NET_BIND_SERVICE: 10, CAP_NET_BROADCAST: 11, CAP_NET_ADMIN: 12, CAP_NET_RAW: 13,
  CAP_IPC_LOCK: 14, CAP_IPC_OWNER: 15, CAP_SYS_MODULE: 16, CAP_SYS_RAWIO: 17, CAP_SYS_CHROOT: 18,
  CAP_SYS_PTRACE: 19, CAP_SYS_PACCT: 20, CAP_SYS_ADMIN: 21, CAP_SYS_BOOT: 22, CAP_SYS_NICE: 23,
  CAP_SYS_RESOURCE: 24, CAP_SYS_TIME: 25, CAP_SYS_TTY_CONFIG: 26, CAP_MKNOD: 27, CAP_LEASE: 28,
  CAP_AUDIT_WRITE: 29, CAP_AUDIT_CONTROL: 30, CAP_SETFCAP: 31, CAP_MAC_OVERRIDE: 32,
  CAP_MAC_ADMIN: 33, CAP_SYSLOG: 34, CAP_WAKE_ALARM: 35, CAP_BLOCK_SUSPEND: 36, CAP_AUDIT_READ: 37,
  CAP_PERFMON: 38, CAP_BPF: 39, CAP_CHECKPOINT_RESTORE: 40,
})

const hex_mask = (value) => {
  const text = String(value ?? '0').replace(/^0x/i, '')
  return /^[0-9a-f]+$/i.test(text) ? BigInt(`0x${text}`) : 0n
}

export const capabilities_of_mask = (value) => {
  const mask = typeof value === 'bigint' ? value : hex_mask(value)
  return Object.entries(CAPABILITY_NUMBERS)
    .filter(([, bit]) => ((mask >> BigInt(bit)) & 1n) === 1n)
    .map(([name]) => name)
}

const status_field = (fields, key) => fields.get(key) ?? null
const first_number = (value) => {
  const parsed = Number.parseInt(String(value ?? '').split(/\s+/)[0], 10)
  return Number.isFinite(parsed) ? parsed : null
}

export const parse_proc_status = (text) => {
  const fields = new Map()
  for (const line of String(text ?? '').split('\n')) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    fields.set(line.slice(0, index), line.slice(index + 1).trim())
  }
  const cap_eff = status_field(fields, 'CapEff')
  const cap_bnd = status_field(fields, 'CapBnd')
  return {
    uid: first_number(status_field(fields, 'Uid')),
    gid: first_number(status_field(fields, 'Gid')),
    cap_eff,
    cap_bnd,
    capabilities: cap_eff === null ? [] : capabilities_of_mask(cap_eff),
  }
}

const normalize_identity = (value) => {
  const source = value !== null && typeof value === 'object' ? value : {}
  const from_mask = source.cap_eff !== undefined && source.cap_eff !== null ? capabilities_of_mask(source.cap_eff) : []
  const capabilities = Array.isArray(source.capabilities) ? [...source.capabilities] : from_mask
  return {
    uid: source.uid ?? null,
    gid: source.gid ?? null,
    cap_eff: source.cap_eff ?? null,
    cap_bnd: source.cap_bnd ?? null,
    capabilities,
  }
}

export const needs_root = (identity) => (identity?.uid ?? null) !== 0

export const current_identity = async (options = {}) => {
  if (options.identity !== undefined && options.identity !== null) return normalize_identity(options.identity)
  const read = options.readFile ?? readFile
  const text = await Promise.resolve().then(() => read('/proc/self/status', { encoding: 'utf8' })).catch(the_error)
  if (text instanceof Error) {
    return normalize_identity({ uid: options.uid ?? null, gid: options.gid ?? null })
  }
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
  const source = definition ?? {}
  const scope = source.scope ?? 'session'
  const errors = []
  if (scope !== 'system') {
    if (source.user !== undefined && source.user !== null) errors.push({ field: 'user', message: 'only allowed for system scope' })
    if (source.group !== undefined && source.group !== null) errors.push({ field: 'group', message: 'only allowed for system scope' })
    if (Array.isArray(source.groups) && source.groups.length > 0) errors.push({ field: 'groups', message: 'only allowed for system scope' })
    if (Array.isArray(source.capabilities) && source.capabilities.length > 0) errors.push({ field: 'capabilities', message: 'only allowed for system scope' })
  }
  return { ok: errors.length === 0, errors }
}

export const system_privileges_required = (definition) => {
  const source = definition ?? {}
  if (source.scope !== 'system') return false
  if (source.user !== undefined && source.user !== null) return true
  if (source.group !== undefined && source.group !== null) return true
  if (Array.isArray(source.groups) && source.groups.length > 0) return true
  return Array.isArray(source.capabilities) && source.capabilities.length > 0
}

const exists = async (path, stat_fn) => {
  const result = await Promise.resolve().then(() => stat_fn(path)).catch(the_error)
  return !(result instanceof Error) && result !== null && result !== undefined
}

export const find_setpriv = async (options = {}) => {
  if (typeof options.setpriv === 'string' && options.setpriv !== '') return options.setpriv
  if (options.setpriv === true || options.has_setpriv === true) return 'setpriv'
  if (options.has_setpriv === false) return null
  if (typeof options.which === 'function') {
    const found = await Promise.resolve().then(() => options.which('setpriv')).catch(the_error)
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
  const source = definition ?? {}
  if (source.scope !== 'system') return argv.map(String)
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
  if (flags.length === 0) return argv.map(String)
  return [options.setpriv ?? 'setpriv', ...flags, ...argv.map(String)]
}

export const prepare_system_spawn = async (definition, argv, options = {}) => {
  const base = argv.map(String)
  if ((definition?.scope ?? 'session') !== 'system') return { ok: true, argv: base, applied: false }
  const checked = await check_system_privileges(definition, options)
  if (!checked.ok) return checked
  const built = build_setpriv_argv(definition, base, { setpriv: checked.setpriv ?? options.setpriv })
  return { ok: true, argv: built, applied: built.length !== base.length || built[0] !== base[0] }
}

export const build_setpriv = build_setpriv_argv
