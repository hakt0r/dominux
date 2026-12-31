import { WORKERS } from '../../src/subsystems/index.js'
import { normalize } from '../../src/service/definition.js'
import { COMPONENTS } from '../session/components.js'
import { decide_manager } from './delegate.js'
import { has } from './collection.js'
export const MODES = Object.freeze({
  INHERIT: 'inherit',
  BUILTIN: 'builtin',
  SYSTEM: 'system',
  BUNDLE: 'bundle',
  DISABLED: 'disabled',
  MISSING: 'missing',
})
const CHOICES = new Set(['inherit', 'builtin', 'system', 'bundle', 'off'])
const PREFERENCES = new Set(['inherit', 'builtin', 'system', 'bundle'])
const basename = (path) => String(path ?? '').split('/').pop()
const binary_valid = (value) => typeof value === 'string' && value !== '' && !value.startsWith('<')
const system_or_bundle = (mode) => mode === MODES.SYSTEM || mode === MODES.BUNDLE
const component_of = (definition) => (definition.component === null ? null : COMPONENTS[definition.component] ?? null)
const choice_of = (definition, context) => {
  const raw = (context.services ?? context.overrides)?.[definition.name]
  if (raw === false || raw === 'off' || raw === 'disabled') return 'off'
  if (raw === true) return 'inherit'
  return typeof raw === 'string' && CHOICES.has(raw) ? raw : null
}
const global_prefer = (context) => (PREFERENCES.has(context.prefer) ? context.prefer : null)
const enabled_flag = (enabled, definition) => {
  if (typeof enabled === 'function') return enabled(definition) === true
  return typeof enabled === 'object' ? has(enabled, definition.name) : Boolean(enabled)
}
const enabled_of = (definition, context, choice) => {
  if (definition.name === 'server') return true
  if (choice === 'off') return false
  if (choice !== null) return true
  if (context.enabled !== undefined && context.enabled !== null) return enabled_flag(context.enabled, definition)
  if (context.profile !== undefined && context.profile !== null) {
    return (definition.enabledBy ?? []).includes(context.profile)
  }
  return (definition.enabledBy ?? []).length > 0
}
const ready_name = (definition) => {
  if (typeof definition.ready === 'string' && definition.ready.startsWith('dbus-name:')) {
    const name = definition.ready.slice('dbus-name:'.length)
    if (name !== '') return name
  }
  return definition.readyName ?? null
}
const inherit_env_names = (definition) => {
  if (definition.name === 'dbus-system') return []
  const component = component_of(definition)
  if (component?.inheritEnv?.length) return component.inheritEnv
  if (definition.name === 'dbus') return ['DBUS_SESSION_BUS_ADDRESS']
  if (definition.name === 'audio') return ['PIPEWIRE_REMOTE', 'PULSE_SERVER']
  return []
}
const inherit_sockets = (definition) => {
  if (definition.name !== 'dbus-system') {
    const component = component_of(definition)
    if (component?.sockets?.length) return component.sockets
  }
  return (definition.sockets ?? []).map((socket) => socket.path)
}
const env_alive = (keys, env) => keys.some((key) => typeof env?.[key] === 'string' && env[key] !== '')
const socket_alive = (paths, context) =>
  paths.some((path) => (path.startsWith('/') ? has(context.live_sockets, path) : has(context.sockets, path)))
const name_alive = (definition, context) => {
  const name = ready_name(definition)
  if (name === null) return null
  if (has(context.names, name) || has(context.dbus_names, name)) return name
  return has(context.dbus?.[definition.readyBus ?? 'session'], name) ? name : null
}
const host_contract = (definition, context) => {
  if (env_alive(inherit_env_names(definition), context.env)) return 'env'
  if (socket_alive(inherit_sockets(definition), context)) return 'socket'
  const name = name_alive(definition, context)
  if (name !== null) return `name:${name}`
  if ((component_of(definition)?.kind === 'bus' || definition.name === 'secrets') && context.inheritedBus === true) {
    return 'inherited-bus'
  }
  return null
}
const inherit_result = (definition, host) => ({ mode: MODES.INHERIT, binary: null, exec: null, host, reason: null })
const inherit_attempt = (definition, context, choice) => {
  if (definition.inherit === 'never' || (choice !== null && choice !== 'inherit')) return null
  const preference = global_prefer(context)
  if (choice === null && preference !== null && preference !== 'inherit') return null
  if (choice === 'inherit' || preference === 'inherit') {
    return inherit_result(definition, host_contract(definition, context) ?? 'forced')
  }
  const allowed = definition.inherit === 'host' || (definition.inherit === 'nested' && context.nested === true)
  if (!allowed) return null
  const host = host_contract(definition, context)
  return host === null ? null : inherit_result(definition, host)
}
const system_candidates = (definition) => {
  const component = component_of(definition)
  const values = [definition.exec?.binary, ...(component?.binaries ?? [])].filter(binary_valid)
  const binaries = values.filter((value) => !value.startsWith('/'))
  const paths = [...values.filter((value) => value.startsWith('/')), ...(component?.paths ?? [])]
  return { binaries: [...new Set(binaries)], paths: [...new Set(paths)] }
}
const EXTERNAL_ARGS = {
  'dbus:dbus-daemon': (context) => [
    '--session',
    '--nofork',
    '--address',
    `unix:path=${context.runtime ?? '/run/dominux'}/bus`,
  ],
  'dbus-system:dbus-daemon': () => ['--system', '--nofork', '--address', 'unix:path=/run/dbus/system_bus_socket'],
  'audio:pulseaudio': () => ['--daemonize=no', '--exit-idle-time=-1', '--log-target=stderr'],
  'secrets:gnome-keyring-daemon': () => ['--replace', '--components=secrets', '--foreground'],
}
const external_args = (definition, binary, context) => {
  const name = basename(binary)
  const fixed = EXTERNAL_ARGS[`${definition.name}:${name}`]
  if (fixed !== undefined) return fixed(context)
  if (definition.name === 'secrets') return ['--daemon']
  return definition.exec?.args ?? []
}
const external_result = (mode, binary, definition, context) => ({
  mode,
  binary,
  exec: { binary, args: external_args(definition, binary, context) },
  host: null,
  reason: null,
})
const try_system = (definition, context) => {
  const candidates = system_candidates(definition)
  const binary = candidates.binaries.find((name) => has(context.binaries, name))
  if (binary !== undefined) return external_result(MODES.SYSTEM, binary, definition, context)
  const path = candidates.paths.find((candidate) => has(context.paths, candidate) || has(context.binaries, candidate))
  return path === undefined ? null : external_result(MODES.SYSTEM, path, definition, context)
}
const bundle_keys = (definition, candidate) => {
  const component = component_of(definition)
  const keys = []
  if (component !== null) keys.push(`${component.id}/${candidate}`, `${component.id}/${basename(candidate)}`)
  keys.push(`${definition.name}/${candidate}`, `${definition.name}/${basename(candidate)}`)
  return keys
}
const try_bundle = (definition, context) => {
  const component = component_of(definition)
  const candidates = [definition.exec?.binary, ...(component?.binaries ?? [])].filter(binary_valid)
  for (const candidate of candidates) {
    for (const key of bundle_keys(definition, candidate)) {
      const path = context.bundle?.[key]
      if (typeof path === 'string') return external_result(MODES.BUNDLE, path, definition, context)
    }
  }
  return null
}
const try_builtin = (definition) => {
  const worker = definition.exec?.builtin
  return typeof worker === 'string' && Object.hasOwn(WORKERS, worker)
    ? { mode: MODES.BUILTIN, binary: null, exec: { builtin: worker }, host: null, reason: null }
    : null
}
const preference_order = (definition, context, choice) => {
  const intent = ['builtin', 'system', 'bundle'].includes(choice)
    ? choice
    : global_prefer(context) ?? definition.prefer ?? (definition.exec?.builtin ? 'builtin' : 'system')
  if (intent === 'builtin') return ['builtin', 'system', 'bundle']
  if (intent === 'bundle') return ['bundle', 'system']
  return ['system', 'bundle']
}
const ATTEMPTS = {
  builtin: (definition) => try_builtin(definition),
  system: (definition, context) => try_system(definition, context),
  bundle: (definition, context) => try_bundle(definition, context),
}
const missing_result = () => ({ mode: MODES.MISSING, binary: null, exec: null, host: null, reason: 'missing' })
const preferred = (definition, context, choice) => {
  for (const mode of preference_order(definition, context, choice)) {
    const found = ATTEMPTS[mode](definition, context)
    if (found !== null) return found
  }
  return missing_result()
}
const manager_of = (definition, mode, context) =>
  mode === MODES.DISABLED || mode === MODES.MISSING
    ? null
    : decide_manager(definition, { ...context, mode }).manager ?? null
const result_of = (definition, values) => ({
  ok: true,
  name: definition.name,
  definition,
  mode: values.mode,
  enabled: values.enabled ?? true,
  binary: values.binary ?? null,
  exec: values.exec ?? null,
  host: values.host ?? null,
  manager: values.manager ?? null,
  reason: values.reason ?? null,
})
const disabled_result = (definition, reason) => result_of(definition, { mode: MODES.DISABLED, enabled: false, reason })
const builtin_result = (definition, manager, exec) => result_of(definition, { mode: MODES.BUILTIN, manager, exec })
const external_audio_definition = (definition, selected) => {
  if (definition.name !== 'audio' || !system_or_bundle(selected.mode)) return definition
  const binary = basename(selected.binary)
  if (binary === 'pipewire') {
    return {
      ...definition,
      ready: 'path:pipewire-0',
      health: definition.health === null ? null : { ...definition.health, path: 'pipewire-0' },
    }
  }
  return binary === 'pulseaudio' ? { ...definition, ready: 'path:pulse/native' } : definition
}
const selected_result = (definition, selected, context) => {
  const resolved = external_audio_definition(definition, selected)
  return result_of(resolved, {
    mode: selected.mode,
    binary: selected.binary,
    exec: selected.exec,
    host: selected.host,
    manager: manager_of(resolved, selected.mode, context),
    reason: selected.reason,
  })
}
const invalid_result = (raw, normalized) => ({
  ok: false,
  name: raw?.name ?? null,
  errors: normalized.errors,
  warnings: normalized.warnings,
  mode: MODES.DISABLED,
  enabled: false,
})
const disabled_by = (definition, context, choice) => {
  if (choice === 'off') return 'off'
  if (!enabled_of(definition, context, choice)) return 'not-enabled'
  if (definition.kind === 'inproc' && definition.name === 'wayland' && context.wayland !== true) {
    return 'wayland-disabled'
  }
  return null
}
export const resolve_service = (raw, context = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) return invalid_result(raw, normalized)
  const definition = normalized.definition
  const choice = choice_of(definition, context)
  const disabled = disabled_by(definition, context, choice)
  if (disabled !== null) return disabled_result(definition, disabled)
  if (definition.kind === 'inproc') return builtin_result(definition, 'in-server', null)
  if (definition.name === 'server') {
    return builtin_result(definition, manager_of(definition, MODES.BUILTIN, context), definition.exec)
  }
  const selected = inherit_attempt(definition, context, choice) ?? preferred(definition, context, choice)
  return selected_result(definition, selected, context)
}
const helper_definition = (name, description, binary, env = {}) => ({
  name,
  description,
  scope: 'session',
  kind: 'daemon',
  exec: { binary, args: [] },
  inherit: 'never',
  prefer: 'system',
  after: ['audio'],
  ready: 'immediate',
  restart: 'on-failure',
  enabledBy: [],
  env,
})
const HELPERS = [
  {
    name: 'audio-session',
    description: 'PipeWire session manager',
    binary: 'wireplumber',
    env: { XDG_STATE_HOME: '{state}' },
  },
  {
    name: 'audio-pulse',
    description: 'PipeWire PulseAudio bridge',
    binary: 'pipewire-pulse',
    env: { XDG_RUNTIME_DIR: '{runtime}', XDG_STATE_HOME: '{state}' },
  },
]
export const helper_definitions = (definition, resolution, context) => {
  if (definition.name !== 'audio' || !system_or_bundle(resolution.mode)) return []
  if (basename(resolution.binary) !== 'pipewire') return []
  return HELPERS
    .filter((helper) => has(context.binaries, helper.binary))
    .map((helper) => helper_definition(helper.name, helper.description, helper.binary, helper.env))
}
