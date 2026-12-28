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
  return SPEC_SIMPLE.test(text) && !text.includes('$') ? text : exec_line([text])
}
export const exec_line_spec = (argv) => argv.map(spec_quote).join(' ')
const octal = (mode) => `0${(Number(mode) & 0o777).toString(8).padStart(3, '0')}`
const nullable = (key, value) => (value ? `${key}=${value}` : null)
const lines_of = (items) => items.filter((item) => item !== null && item !== undefined && item !== '')
const scope_of = (definition, options) => options.scope ?? definition.scope
const install_section = (wanted) => ['', '[Install]', `WantedBy=${wanted}`, '']
const wanted_by = (scope, kind) =>
  scope === 'system' ? (kind === 'socket' ? 'sockets.target' : 'multi-user.target') : 'dominux-session.target'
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
  const by_name = new Map()
  const by_tag = new Map()
  for (const entry of options.catalog ?? CATALOG) {
    by_name.set(entry.name, entry.name)
    for (const tag of entry.provides ?? []) if (!by_tag.has(tag)) by_tag.set(tag, entry.name)
  }
  return { by_name, by_tag }
}
const suffix = (template, fallback) => (template ? `@%i${fallback}` : fallback)
const is_unit_name = (dep) => TERMINAL.has(dep.slice(dep.lastIndexOf('.')))
const dep_unit = (dep, index, template = false) => {
  if (is_unit_name(dep)) return dep
  const target = index.by_name.get(dep) ?? index.by_tag.get(dep) ?? dep
  return `dominux-${target}${suffix(template, '.service')}`
}
const mapped_deps = (values, index, template = false) => (values ?? []).map((dep) => dep_unit(dep, index, template))
const socket_unit = (name, template = false) => `dominux-${name}${suffix(template, '.socket')}`
const service_unit = (name, template = false) => `dominux-${name}${suffix(template, '.service')}`
export const exec_start = (definition, options) => {
  const exec = definition.exec
  if (exec?.builtin !== undefined) {
    return exec_line_spec([`${options.root ?? DEFAULT_ROOT}/current/bin/dominux`, 'service', 'exec', exec.builtin])
  }
  if (exec?.binary !== undefined) return exec_line_spec([exec.binary, ...(exec.args ?? [])])
  return null
}
const unit_dep_lines = (definition, index, options) => {
  const template = options.template === true
  const after = mapped_deps(definition.after, index, template)
  const requires = mapped_deps(definition.requires, index, template)
  if (definition.sockets.length > 0) {
    after.unshift(socket_unit(definition.name, template))
    requires.unshift(socket_unit(definition.name, template))
  }
  const deps = [
    ['After', after],
    ['Before', mapped_deps(definition.before, index, template)],
    ['Requires', requires],
    ['Wants', mapped_deps(definition.wants, index, template)],
    ['Conflicts', mapped_deps(definition.conflicts, index, template)],
  ]
  return deps.filter(([, values]) => values.length > 0).map(([key, values]) => `${key}=${values.join(' ')}`)
}
const start_limit_lines = (definition) => [
  `StartLimitIntervalSec=${definition.startLimit.intervalSec}s`,
  `StartLimitBurst=${definition.startLimit.count}`,
]
const unit_deps = (definition, index, options) => {
  const out = ['[Unit]', `Description=${definition.description}`, ...unit_dep_lines(definition, index, options)]
  if (scope_of(definition, options) !== 'system') out.push('PartOf=dominux.service')
  out.push(...start_limit_lines(definition))
  return out
}
const capability_lines = (definition) => {
  if (definition.capabilities.length === 0) return []
  const caps = definition.capabilities.join(' ')
  return [`AmbientCapabilities=${caps}`, `CapabilityBoundingSet=${caps}`]
}
const privilege_lines = (definition) =>
  lines_of([
    nullable('User', definition.user),
    nullable('Group', definition.group),
    definition.groups.length > 0 ? `SupplementaryGroups=${definition.groups.join(' ')}` : null,
    ...capability_lines(definition),
  ])
const cgroup_lines = (definition, scope) => {
  const cgroup = definition.cgroup ?? {}
  const slice = cgroup.slice ?? (scope === 'system' ? 'dominux-system.slice' : 'dominux.slice')
  return lines_of([
    `Slice=${slice}`,
    nullable('MemoryMax', cgroup.memoryMax),
    nullable('MemoryHigh', cgroup.memoryHigh),
    nullable('TasksMax', cgroup.tasksMax),
    nullable('CPUWeight', cgroup.cpuWeight),
  ])
}
const environment_of = (definition, roots, options) => {
  const session_id = options.template === true ? '%i' : undefined
  const env = service_environment(definition, roots, session_id === undefined ? {} : { session_id })
  env.DOMINUX_MANAGED_BY = definition.env?.DOMINUX_MANAGED_BY ?? 'systemd'
  return env
}
const environment_lines = (definition, roots, options) =>
  Object.entries(environment_of(definition, roots, options))
    .filter(([key]) => key !== 'NOTIFY_SOCKET')
    .map(([key, value]) => `Environment="${env_value(key)}=${env_value(value)}"`)
const service_type = (definition) =>
  definition.ready === 'notify' ? 'notify' : definition.kind === 'oneshot' ? 'oneshot' : 'simple'
const exec_lines = (definition, options) => [
  `ExecStart=${exec_start(definition, options)}`,
  `Restart=${definition.restart}`,
  `RestartSec=${definition.restartSec}s`,
  `TimeoutStopSec=${definition.stopTimeoutSec}s`,
  `KillSignal=${definition.killSignal}`,
]
const env_file_lines = (definition) => definition.envFile.map((file) => `EnvironmentFile=${file}`)
const directory_lines = (definition, roots) =>
  roots.scope === 'system'
    ? [`RuntimeDirectory=dominux/${definition.name}`, `StateDirectory=dominux/${definition.name}`]
    : []
const service_body = (definition, options, roots) => {
  const type = service_type(definition)
  return [
    '',
    '[Service]',
    `Type=${type}`,
    ...(type === 'notify' ? ['NotifyAccess=main'] : []),
    ...(definition.watchdogSec > 0 ? [`WatchdogSec=${definition.watchdogSec}s`] : []),
    ...exec_lines(definition, options),
    ...privilege_lines(definition),
    ...env_file_lines(definition),
    ...environment_lines(definition, roots, options),
    ...cgroup_lines(definition, roots.scope),
    ...directory_lines(definition, roots),
    ...(options.delegate === true ? ['Delegate=yes'] : []),
    'StandardOutput=journal',
    'StandardError=journal',
    `SyslogIdentifier=dominux-${definition.name}`,
  ]
}
const render_service = (definition, options, roots) => {
  const out = [...unit_deps(definition, dep_index(options), options), ...service_body(definition, options, roots)]
  return [...out, ...install_section(options.wanted_by ?? wanted_by(roots.scope, 'service'))].join('\n')
}
const listen_stream = (socket, roots) => socket.path.startsWith('/') ? socket.path : `${roots.runtime}/${socket.path}`
const listen_lines = (definition, roots, options) => {
  const template = options.template === true
  const out = [
    '[Unit]',
    `Description=${definition.description} socket`,
    `Before=${service_unit(definition.name, template)}`,
    '',
    '[Socket]',
  ]
  for (const socket of definition.sockets) out.push(`ListenStream=${listen_stream(socket, roots)}`)
  if (definition.sockets.length > 0) out.push(`SocketMode=${octal(definition.sockets[0].mode)}`)
  out.push('DirectoryMode=0700', 'RemoveOnStop=yes', 'Accept=no')
  return out
}
const render_socket = (definition, options, roots) => {
  const out = listen_lines(definition, roots, options)
  if (scope_of(definition, options) !== 'system') out.push('PartOf=dominux.service')
  return [...out, ...install_section(options.socket_wanted_by ?? wanted_by(roots.scope, 'socket'))].join('\n')
}
const unit_names_for = (definition, template) => ({
  service: template ? `dominux-${definition.name}@.service` : service_unit(definition.name),
  socket: template ? `dominux-${definition.name}@.socket` : socket_unit(definition.name),
})
export const render_definition = (raw, options = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return { ok: false, errors: normalized.errors, warnings: normalized.warnings }
  const definition = normalized.definition
  const roots = roots_of(definition, options)
  const names = unit_names_for(definition, options.template === true)
  const files = { [names.service]: render_service(definition, options, roots) }
  if (definition.sockets.length > 0) files[names.socket] = render_socket(definition, options, roots)
  return {
    ok: true,
    name: definition.name,
    definition,
    roots,
    service: files[names.service],
    socket: files[names.socket] ?? null,
    files,
  }
}
