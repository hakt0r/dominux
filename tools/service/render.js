import { exec_line } from 'rt:service'
import { normalize } from '../../src/service/definition.js'
import { service_environment } from '../../src/service/settings.js'
import { CATALOG } from './catalog/index.js'
const DEFAULT_ROOT = '%h/.local/share/dominux', TERMINAL = new Set(['.target', '.service', '.socket']), SPEC_SIMPLE = /^[A-Za-z0-9_./:@+=,%-]+$/
const env_value = (value) => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ')
const spec_quote = (value) => {
  const text = String(value)
  return SPEC_SIMPLE.test(text) && !text.includes('$') ? text : exec_line([text])
}
export const exec_line_spec = (argv) => argv.map(spec_quote).join(' ')
const octal = (mode) => `0${(Number(mode) & 0o777).toString(8).padStart(3, '0')}`
const nullable = (key, value) => (value ? `${key}=${value}` : null)
const lines_of = (items) => items.filter((item) => item !== null && item !== undefined && item !== '')
const scope_of = (definition, options) => options.scope ?? definition.scope
const wanted_by = (scope, kind) => (scope === 'system' ? (kind === 'socket' ? 'sockets.target' : 'multi-user.target') : 'dominux-session.target')
const roots_of = (definition, options) => {
  const scope = scope_of(definition, options)
  if (scope === 'system') {
    return { scope, runtime: options.runtime ?? '/run/dominux', state: options.state ?? '/var/lib/dominux', log: options.log ?? '/var/log/dominux',}
  }
  const template = options.template === true
  return { scope, runtime: options.runtime ?? (template ? '%t/dominux/sessions/%i' : '%t/dominux'), state: options.state ?? '%S/dominux', log: options.log ?? null }
}
const dep_index = (options) => {
  const by_name = new Map(), by_tag = new Map()
  for (const entry of options.catalog ?? CATALOG) {
    by_name.set(entry.name, entry.name)
    for (const tag of entry.provides ?? []) if (!by_tag.has(tag)) by_tag.set(tag, entry.name)
  }
  return { by_name, by_tag }
}
const suffix = (template, fallback) => (template ? `@%i${fallback}` : fallback)
const dep_unit = (dep, index, template = false) => {
  if (dep.endsWith('.target') || dep.endsWith('.service') || dep.endsWith('.socket') || TERMINAL.has(dep.slice(dep.lastIndexOf('.')))) return dep
  const target = index.by_name.get(dep) ?? index.by_tag.get(dep) ?? dep
  return `dominux-${target}${suffix(template, '.service')}`
}
const mapped_deps = (values, index, template = false) => (values ?? []).map((dep) => dep_unit(dep, index, template))
const socket_unit = (name, template = false) => `dominux-${name}${suffix(template, '.socket')}`
const service_unit = (name, template = false) => `dominux-${name}${suffix(template, '.service')}`
export const exec_start = (definition, options) => {
  const exec = definition.exec
  if (exec?.builtin !== undefined) return exec_line_spec([`${options.root ?? DEFAULT_ROOT}/current/bin/dominux`, 'service', 'exec', exec.builtin])
  if (exec?.binary !== undefined) return exec_line_spec([exec.binary, ...(exec.args ?? [])])
  return null
}
const unit_deps = (definition, index, options) => {
  const template = options.template === true
  const out = ['[Unit]', `Description=${definition.description}`]
  const after = [...mapped_deps(definition.after, index, template)], requires = [...mapped_deps(definition.requires, index, template)]
  if (definition.sockets.length > 0) {
    after.unshift(socket_unit(definition.name, template))
    requires.unshift(socket_unit(definition.name, template))
  }
  const deps = [['After', after], ['Before', mapped_deps(definition.before, index, template)], ['Requires', requires], ['Wants', mapped_deps(definition.wants, index, template)], ['Conflicts', mapped_deps(definition.conflicts, index, template)]]
  for (const [key, values] of deps) if (values.length > 0) out.push(`${key}=${values.join(' ')}`)
  if (scope_of(definition, options) !== 'system') out.push('PartOf=dominux.service')
  out.push(`StartLimitIntervalSec=${definition.startLimit.intervalSec}s`, `StartLimitBurst=${definition.startLimit.count}`)
  return out
}
const privilege_lines = (definition) => {
  const caps = definition.capabilities.join(' ')
  return lines_of([nullable('User', definition.user), nullable('Group', definition.group),
    definition.groups.length > 0 ? `SupplementaryGroups=${definition.groups.join(' ')}` : null,
    ...(definition.capabilities.length === 0 ? [] : [`AmbientCapabilities=${caps}`, `CapabilityBoundingSet=${caps}`]),])
}
const cgroup_lines = (definition, scope) => {
  const cgroup = definition.cgroup ?? {}
  return lines_of([`Slice=${cgroup.slice ?? (scope === 'system' ? 'dominux-system.slice' : 'dominux.slice')}`,
    nullable('MemoryMax', cgroup.memoryMax), nullable('MemoryHigh', cgroup.memoryHigh),
    nullable('TasksMax', cgroup.tasksMax), nullable('CPUWeight', cgroup.cpuWeight),])
}
const environment_lines = (definition, roots, options) => {
  const session_id = options.template === true ? '%i' : undefined, env = service_environment(definition, roots, session_id === undefined ? {} : { session_id })
  env.DOMINUX_MANAGED_BY = definition.env?.DOMINUX_MANAGED_BY ?? 'systemd'
  return Object.entries(env)
    .filter(([key]) => key !== 'NOTIFY_SOCKET')
    .map(([key, value]) => `Environment="${env_value(key)}=${env_value(value)}"`)
}
const service_type = (definition) => (definition.ready === 'notify' ? 'notify' : definition.kind === 'oneshot' ? 'oneshot' : 'simple')
const service_body = (definition, options, roots) => {
  const type = service_type(definition)
  const out = ['', '[Service]', `Type=${type}`]
  if (type === 'notify') out.push('NotifyAccess=main')
  if (definition.watchdogSec > 0) out.push(`WatchdogSec=${definition.watchdogSec}s`)
  out.push(`ExecStart=${exec_start(definition, options)}`, `Restart=${definition.restart}`,
    `RestartSec=${definition.restartSec}s`, `TimeoutStopSec=${definition.stopTimeoutSec}s`, `KillSignal=${definition.killSignal}`,)
  out.push(...privilege_lines(definition))
  for (const file of definition.envFile) out.push(`EnvironmentFile=${file}`)
  out.push(...environment_lines(definition, roots, options), ...cgroup_lines(definition, roots.scope))
  if (roots.scope === 'system') out.push(`RuntimeDirectory=dominux/${definition.name}`, `StateDirectory=dominux/${definition.name}`)
  if (options.delegate === true) out.push('Delegate=yes')
  out.push('StandardOutput=journal', 'StandardError=journal', `SyslogIdentifier=dominux-${definition.name}`)
  return out
}
const render_service = (definition, options, roots) => {
  const out = [...unit_deps(definition, dep_index(options), options), ...service_body(definition, options, roots)]
  out.push('', '[Install]', `WantedBy=${options.wanted_by ?? wanted_by(roots.scope, 'service')}`, '')
  return out.join('\n')
}
const listen_lines = (definition, roots, options) => {
  const template = options.template === true
  const out = ['[Unit]', `Description=${definition.description} socket`, `Before=${service_unit(definition.name, template)}`, '', '[Socket]']
  for (const socket of definition.sockets) out.push(`ListenStream=${socket.path.startsWith('/') ? socket.path : `${roots.runtime}/${socket.path}`}`)
  if (definition.sockets.length > 0) out.push(`SocketMode=${octal(definition.sockets[0].mode)}`)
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
  const definition = normalized.definition, roots = roots_of(definition, options), template = options.template === true
  const service_name = template ? `dominux-${definition.name}@.service` : service_unit(definition.name)
  const socket_name = template ? `dominux-${definition.name}@.socket` : socket_unit(definition.name)
  const files = { [service_name]: render_service(definition, options, roots) }
  if (definition.sockets.length > 0) files[socket_name] = render_socket(definition, options, roots)
  return { ok: true, name: definition.name, definition, roots, service: files[service_name], socket: files[socket_name] ?? null, files }
}
