import { WORKERS } from '../../src/subsystems/index.js'
import { normalize } from '../../src/service/definition.js'
import { COMPONENTS } from '../session/components.js'
import { decide_manager } from './delegate.js'

export const MODES = Object.freeze({
  INHERIT: 'inherit',
  BUILTIN: 'builtin',
  SYSTEM: 'system',
  BUNDLE: 'bundle',
  DISABLED: 'disabled',
  MISSING: 'missing',
})

const CHOICES = Object.freeze(['inherit', 'builtin', 'system', 'bundle', 'off'])
const PREFERENCES = Object.freeze(['inherit', 'builtin', 'system', 'bundle'])
const basename = (path) => String(path ?? '').split('/').pop()
const has = (collection, value) => {
  if (collection === null || collection === undefined) return false
  if (typeof collection.has === 'function') return collection.has(value)
  if (Array.isArray(collection)) return collection.includes(value)
  if (typeof collection === 'object') return collection[value] === true
  return false
}
const component_of = (definition) => (definition.component === null ? null : COMPONENTS[definition.component] ?? null)

const choice_of = (definition, context) => {
  const map = context.services ?? context.overrides
  const raw = map?.[definition.name]
  if (raw === false || raw === 'off' || raw === 'disabled') return 'off'
  if (raw === true) return 'inherit'
  if (typeof raw === 'string' && CHOICES.includes(raw)) return raw
  return null
}

const global_prefer = (context) => (PREFERENCES.includes(context.prefer) ? context.prefer : null)

const enabled_of = (definition, context, choice) => {
  if (definition.name === 'server') return true
  if (choice === 'off') return false
  if (choice !== null) return true
  if (context.enabled !== undefined && context.enabled !== null) {
    const enabled = context.enabled
    if (typeof enabled === 'function') return enabled(definition) === true
    if (typeof enabled === 'object') return has(enabled, definition.name)
    return Boolean(enabled)
  }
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
  if (definition.name === 'dbus-system') return (definition.sockets ?? []).map((socket) => socket.path)
  const component = component_of(definition)
  if (component?.sockets?.length) return component.sockets
  return (definition.sockets ?? []).map((socket) => socket.path)
}

const env_alive = (keys, env) => keys.some((key) => typeof env?.[key] === 'string' && env[key] !== '')

const socket_alive = (paths, context) =>
  paths.some((path) => (path.startsWith('/') ? has(context.live_sockets, path) : has(context.sockets, path)))

const name_alive = (definition, context) => {
  const name = ready_name(definition)
  if (name === null) return null
  if (has(context.names, name) || has(context.dbus_names, name)) return name
  const bus = definition.readyBus ?? 'session'
  if (has(context.dbus?.[bus], name)) return name
  return null
}

const host_contract = (definition, context) => {
  if (env_alive(inherit_env_names(definition), context.env)) return 'env'
  if (socket_alive(inherit_sockets(definition), context)) return 'socket'
  const name = name_alive(definition, context)
  if (name !== null) return `name:${name}`
  if (component_of(definition)?.kind === 'bus' && context.inheritedBus === true) return 'inherited-bus'
  if (definition.name === 'secrets' && context.inheritedBus === true) return 'inherited-bus'
  return null
}

const inherit_result = (definition, host) => ({
  mode: MODES.INHERIT,
  binary: null,
  exec: null,
  host,
  reason: null,
})

const inherit_attempt = (definition, context, choice) => {
  if (definition.inherit === 'never') return null
  if (choice !== null && choice !== 'inherit') return null
  const preference = global_prefer(context)
  if (choice === null && preference !== null && preference !== 'inherit') return null
  const forced = choice === 'inherit' || preference === 'inherit'
  if (forced) return inherit_result(definition, host_contract(definition, context) ?? 'forced')
  const allowed = definition.inherit === 'host' || (definition.inherit === 'nested' && context.nested === true)
  if (!allowed) return null
  const host = host_contract(definition, context)
  return host === null ? null : inherit_result(definition, host)
}

const system_candidates = (definition) => {
  const component = component_of(definition)
  const binaries = []
  const paths = []
  const add_binary = (value) => {
    if (typeof value !== 'string' || value === '' || value.startsWith('<')) return
    if (value.startsWith('/')) paths.push(value)
    else binaries.push(value)
  }
  add_binary(definition.exec?.binary)
  for (const name of component?.binaries ?? []) add_binary(name)
  for (const path of component?.paths ?? []) paths.push(path)
  return { binaries: [...new Set(binaries)], paths: [...new Set(paths)] }
}

const external_args = (definition, binary, context) => {
  const name = basename(binary)
  if (definition.name === 'dbus' && name === 'dbus-daemon') {
    return ['--session', '--nofork', '--address', `unix:path=${context.runtime ?? '/run/dominux'}/bus`]
  }
  if (definition.name === 'dbus-system' && name === 'dbus-daemon') {
    return ['--system', '--nofork', '--address', 'unix:path=/run/dbus/system_bus_socket']
  }
  if (definition.name === 'audio' && name === 'pulseaudio') {
    return ['--daemonize=no', '--exit-idle-time=-1', '--log-target=stderr']
  }
  if (definition.name === 'secrets' && name === 'gnome-keyring-daemon') {
    return ['--replace', '--components=secrets', '--daemonize']
  }
  if (definition.name === 'secrets') return ['--daemon']
  return definition.exec?.args ?? []
}

const system_result = (binary, definition, context) => ({
  mode: MODES.SYSTEM,
  binary,
  exec: { binary, args: external_args(definition, binary, context) },
  host: null,
  reason: null,
})

const try_system = (definition, context) => {
  const candidates = system_candidates(definition)
  const binary = candidates.binaries.find((name) => has(context.binaries, name))
  if (binary !== undefined) return system_result(binary, definition, context)
  const path = candidates.paths.find((candidate) => has(context.paths, candidate) || has(context.binaries, candidate))
  return path === undefined ? null : system_result(path, definition, context)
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
  const candidates = [definition.exec?.binary, ...(component?.binaries ?? [])]
    .filter((value) => typeof value === 'string' && value !== '' && !value.startsWith('<'))
  for (const candidate of candidates) {
    for (const key of bundle_keys(definition, candidate)) {
      const path = context.bundle?.[key]
      if (typeof path === 'string') {
        return { mode: MODES.BUNDLE, binary: path, exec: { binary: path, args: external_args(definition, path, context) }, host: null, reason: null }
      }
    }
  }
  return null
}

const try_builtin = (definition) => {
  const worker = definition.exec?.builtin
  if (typeof worker !== 'string' || !Object.hasOwn(WORKERS, worker)) return null
  return { mode: MODES.BUILTIN, binary: null, exec: { builtin: worker }, host: null, reason: null }
}

const preference_order = (definition, context, choice) => {
  const intent = ['builtin', 'system', 'bundle'].includes(choice)
    ? choice
    : global_prefer(context) ?? definition.prefer ?? (definition.exec?.builtin ? 'builtin' : 'system')
  if (intent === 'builtin') return ['builtin', 'system', 'bundle']
  if (intent === 'bundle') return ['bundle', 'system']
  return ['system', 'bundle']
}

const attempt_mode = (mode, definition, context) => {
  if (mode === 'builtin') return try_builtin(definition)
  if (mode === 'system') return try_system(definition, context)
  return try_bundle(definition, context)
}

const preferred = (definition, context, choice) => {
  for (const mode of preference_order(definition, context, choice)) {
    const found = attempt_mode(mode, definition, context)
    if (found !== null) return found
  }
  return { mode: MODES.MISSING, binary: null, exec: null, host: null, reason: 'missing' }
}

const manager_of = (definition, mode, context) => {
  if (mode === MODES.DISABLED || mode === MODES.MISSING) return null
  return decide_manager(definition, { ...context, mode }).manager ?? null
}

const disabled_result = (definition, context, reason) => ({
  ok: true,
  name: definition.name,
  definition,
  mode: MODES.DISABLED,
  enabled: false,
  binary: null,
  exec: null,
  host: null,
  manager: null,
  reason,
})

export const resolve_service = (raw, context = {}) => {
  const normalized = normalize(raw)
  if (!normalized.ok) {
    return { ok: false, name: raw?.name ?? null, errors: normalized.errors, warnings: normalized.warnings, mode: MODES.DISABLED, enabled: false }
  }
  const definition = normalized.definition
  const choice = choice_of(definition, context)
  if (choice === 'off') return disabled_result(definition, context, 'off')
  const enabled = enabled_of(definition, context, choice)
  if (!enabled) return disabled_result(definition, context, 'not-enabled')
  if (definition.kind === 'inproc' && definition.name === 'wayland' && context.wayland !== true) {
    return disabled_result(definition, context, 'wayland-disabled')
  }
  if (definition.kind === 'inproc') {
    return { ok: true, name: definition.name, definition, mode: MODES.BUILTIN, enabled: true, binary: null, exec: null, host: null, manager: 'in-server', reason: null }
  }
  if (definition.name === 'server') {
    return { ok: true, name: definition.name, definition, mode: MODES.BUILTIN, enabled: true, binary: null, exec: definition.exec, host: null, manager: manager_of(definition, MODES.BUILTIN, context), reason: null }
  }
  const inherited = inherit_attempt(definition, context, choice)
  const selected = inherited ?? preferred(definition, context, choice)
  return {
    ok: true,
    name: definition.name,
    definition,
    mode: selected.mode,
    enabled: true,
    binary: selected.binary,
    exec: selected.exec,
    host: selected.host,
    manager: manager_of(definition, selected.mode, context),
    reason: selected.reason,
  }
}

export const resolve_many = (raws, context = {}) =>
  (raws ?? []).map((raw) => resolve_service(raw, context))

export const helper_definitions = (definition, resolution, context) => {
  if (definition.name !== 'audio') return []
  if (resolution.mode !== MODES.SYSTEM && resolution.mode !== MODES.BUNDLE) return []
  if (basename(resolution.binary) !== 'pipewire') return []
  const helpers = []
  if (has(context.binaries, 'wireplumber')) {
    helpers.push({
      name: 'audio-session',
      description: 'PipeWire session manager',
      scope: 'session',
      kind: 'daemon',
      exec: { binary: 'wireplumber', args: [] },
      inherit: 'never',
      prefer: 'system',
      after: ['audio'],
      ready: 'immediate',
      restart: 'on-failure',
      enabledBy: [],
    })
  }
  if (has(context.binaries, 'pipewire-pulse')) {
    helpers.push({
      name: 'audio-pulse',
      description: 'PipeWire PulseAudio bridge',
      scope: 'session',
      kind: 'daemon',
      exec: { binary: 'pipewire-pulse', args: [] },
      inherit: 'never',
      prefer: 'system',
      after: ['audio'],
      ready: 'immediate',
      restart: 'on-failure',
      enabledBy: [],
    })
  }
  return helpers
}
