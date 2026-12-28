import { exec_line } from 'rt:service'
import { normalize } from '../../src/service/definition.js'
import { service_environment } from '../../src/service/settings.js'
import { CATALOG } from './catalog/index.js'

const DEFAULT_ROOT = '%h/.local/share/dominux'
const TERMINAL = new Set(['.target', '.service', '.socket'])

const SPEC_SIMPLE = /^[A-Za-z0-9_./:@+=,%-]+$/
const env_value = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')
const spec_quote = (value) => {
  const text = String(value)
  if (SPEC_SIMPLE.test(text) && !text.includes('$')) return text
  return exec_line([text])
}
export const exec_line_spec = (argv) => argv.map(spec_quote).join(' ')
const octal = (mode) => `0${(Number(mode) & 0o777).toString(8).padStart(3, '0')}`
const bool_line = (key, value) => (value ? `${key}=${value}` : null)
const lines_of = (items) => items.filter((item) => item !== null && item !== undefined && item !== '')

const scope_of = (definition, options) => options.scope ?? definition.scope
const wanted_by = (scope, kind) => {
  if (scope === 'system') return kind === 'socket' ? 'sockets.target' : 'multi-user.target'
  return 'dominux-session.target'
}

const roots_of = (definition, options) => {
  const scope = scope_of(definition, options)
  if (scope === 'system') {
    return {
      scope,
      runtime: options.runtime ?? '/run/dominux',
      state: options.state ?? '/var/lib/dominux',
      log: options.log ?? '/var/log/dominux',
    }
  }
  const template = options.template === true
  return {
    scope,
    runtime: options.runtime ?? (template ? '%t/dominux/sessions/%i' : '%t/dominux'),
    state: options.state ?? '%S/dominux',
    log: options.log ?? null,
  }
}

const dep_index = (options) => {
  const catalog = options.catalog ?? CATALOG
  const by_name = new Map()
  const by_tag = new Map()
  for (const entry of catalog) {
    by_name.set(entry.name, entry.name)
    for (const tag of entry.provides ?? []) if (!by_tag.has(tag)) by_tag.set(tag, entry.name)
  }
  return { by_name, by_tag }
}

const suffix = (template, fallback) => (template ? `@%i${fallback}` : fallback)

const dep_unit = (dep, index, template = false) => {
  if (TERMINAL.has(dep.slice(dep.lastIndexOf('.'))) || dep.endsWith('.target') || dep.endsWith('.service') || dep.endsWith('.socket')) {
    return dep
  }
  const target = index.by_name.get(dep) ?? index.by_tag.get(dep) ?? dep
  return `dominux-${target}${suffix(template, '.service')}`
}

const mapped_deps = (values, index, template = false) => (values ?? []).map((dep) => dep_unit(dep, index, template))
const socket_unit = (name, template = false) => `dominux-${name}${suffix(template, '.socket')}`
const service_unit = (name, template = false) => `dominux-${name}${suffix(template, '.service')}`

export const exec_start = (definition, options) => {
  const exec = definition.exec
  if (exec?.builtin !== undefined) {
    const root = options.root ?? DEFAULT_ROOT
    return exec_line_spec([`${root}/current/bin/dominux`, 'service', 'exec', exec.builtin])
  }
  if (exec?.binary !== undefined) return exec_line_spec([exec.binary, ...(exec.args ?? [])])
  return null
}

const unit_deps = (definition, index, options) => {
  const template = options.template === true
  const out = ['[Unit]', `Description=${definition.description}`]
  const after = [...mapped_deps(definition.after, index, template)]
  const requires = [...mapped_deps(definition.requires, index, template)]
  if (definition.sockets.length > 0) {
    after.unshift(socket_unit(definition.name, template))
    requires.unshift(socket_unit(definition.name, template))
  }
  for (const [key, values] of [['After', after], ['Before', mapped_deps(definition.before, index, template)], ['Requires', requires], ['Wants', mapped_deps(definition.wants, index, template)], ['Conflicts', mapped_deps(definition.conflicts, index, template)]]) {
    if (values.length > 0) out.push(`${key}=${values.join(' ')}`)
  }
  if (scope_of(definition, options) !== 'system') out.push('PartOf=dominux.service')
  out.push(`StartLimitIntervalSec=${definition.startLimit.intervalSec}s`, `StartLimitBurst=${definition.startLimit.count}`)
  return out
}

const capability_lines = (definition) => {
  if (definition.capabilities.length === 0) return []
  const caps = definition.capabilities.join(' ')
  return [`AmbientCapabilities=${caps}`, `CapabilityBoundingSet=${caps}`]
}

const privilege_lines = (definition) => lines_of([
  bool_line('User', definition.user),
  bool_line('Group', definition.group),
  definition.groups.length > 0 ? `SupplementaryGroups=${definition.groups.join(' ')}` : null,
  ...capability_lines(definition),
])

const cgroup_lines = (definition, scope) => {
  const cgroup = definition.cgroup ?? {}
  const slice = cgroup.slice ?? (scope === 'system' ? 'dominux-system.slice' : 'dominux.slice')
  return lines_of([
    `Slice=${slice}`,
    bool_line('MemoryMax', cgroup.memoryMax),
    bool_line('MemoryHigh', cgroup.memoryHigh),
    bool_line('TasksMax', cgroup.tasksMax),
    bool_line('CPUWeight', cgroup.cpuWeight),
  ])
}

const directory_lines = (definition, scope) => {
  if (scope !== 'system') return []
  return [`RuntimeDirectory=dominux/${definition.name}`, `StateDirectory=dominux/${definition.name}`]
}

const environment_lines = (definition, roots, options) => {
  const session_id = options.template === true ? '%i' : undefined
  const env = service_environment(definition, roots, session_id === undefined ? {} : { session_id })
  env.DOMINUX_MANAGED_BY = definition.env?.DOMINUX_MANAGED_BY ?? 'systemd'
  return Object.entries(env)
    .filter(([key]) => key !== 'NOTIFY_SOCKET')
    .map(([key, value]) => `Environment="${env_value(key)}=${env_value(value)}"`)
}

const service_type = (definition) => {
  if (definition.ready === 'notify') return 'notify'
  if (definition.kind === 'oneshot') return 'oneshot'
  return 'simple'
}

const service_body = (definition, index, options, roots) => {
  const type = service_type(definition)
  const out = ['', '[Service]', `Type=${type}`]
  if (type === 'notify') out.push('NotifyAccess=main')
  if (definition.watchdogSec > 0) out.push(`WatchdogSec=${definition.watchdogSec}s`)
  out.push(`ExecStart=${exec_start(definition, options)}`)
  out.push(`Restart=${definition.restart}`, `RestartSec=${definition.restartSec}s`)
  out.push(`TimeoutStopSec=${definition.stopTimeoutSec}s`, `KillSignal=${definition.killSignal}`)
  for (const line of privilege_lines(definition)) out.push(line)
  for (const file of definition.envFile) out.push(`EnvironmentFile=${file}`)
  for (const line of environment_lines(definition, roots, options)) out.push(line)
  for (const line of cgroup_lines(definition, roots.scope)) out.push(line)
  for (const line of directory_lines(definition, roots.scope)) out.push(line)
  if (options.delegate === true) out.push('Delegate=yes')
  out.push('StandardOutput=journal', 'StandardError=journal', `SyslogIdentifier=dominux-${definition.name}`)
  return out
}

const render_service = (definition, options, roots) => {
  const index = dep_index(options)
  const out = [...unit_deps(definition, index, options), ...service_body(definition, index, options, roots)]
  out.push('', '[Install]', `WantedBy=${options.wanted_by ?? wanted_by(roots.scope, 'service')}`, '')
  return out.join('\n')
}

const root_lines = (definition, template) =>
  ['[Unit]', `Description=${definition.description} socket`, `Before=${service_unit(definition.name, template)}`]

const listen_lines = (definition, roots, options) => {
  const sockets = definition.sockets
  const out = [...root_lines(definition, options.template === true), '', '[Socket]']
  for (const socket of sockets) {
    const path = socket.path.startsWith('/') ? socket.path : `${roots.runtime}/${socket.path}`
    out.push(`ListenStream=${path}`)
  }
  if (sockets.length > 0) out.push(`SocketMode=${octal(sockets[0].mode)}`)
  out.push('DirectoryMode=0700', 'RemoveOnStop=yes', 'Accept=no')
  return out
}

const render_socket = (definition, options, roots) => {
  const out = listen_lines(definition, roots, options)
  if (scope_of(definition, options) !== 'system') out.push('PartOf=dominux.service')
  out.push('', '[Install]', `WantedBy=${options.socket_wanted_by ?? wanted_by(roots.scope, 'socket')}`, '')
  return out.join('\n')
}

export const render_definition = (raw, options = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return { ok: false, errors: normalized.errors, warnings: normalized.warnings }
  const definition = normalized.definition
  const roots = roots_of(definition, options)
  const template = options.template === true
  const service_name = template ? `dominux-${definition.name}@.service` : service_unit(definition.name)
  const socket_name = template ? `dominux-${definition.name}@.socket` : socket_unit(definition.name)
  const files = { [service_name]: render_service(definition, options, roots) }
  if (definition.sockets.length > 0) files[socket_name] = render_socket(definition, options, roots)
  return { ok: true, name: definition.name, definition, roots, service: files[service_name], socket: files[socket_name] ?? null, files }
}

export const render_all = (options = {}) => {
  const catalog = options.catalog ?? CATALOG
  const files = {}
  for (const entry of catalog) {
    const rendered = render_definition(entry, options)
    if (!rendered.ok) continue
    Object.assign(files, rendered.files)
  }
  return files
}

