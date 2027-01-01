import { waitAny } from 'rt:os'
import { spawn_activated } from '../backend/sock.js'
import { connect_control } from '../service/control.js'
import { CATALOG } from '../../tools/service/catalog/index.js'
import { DRIVER_NAME, ERROR_NAMES } from './errors.js'
import { DEFAULT_ACTIVATION_TIMEOUT_MS } from './limits.js'
import { attempt, attempt_or, noop } from '../async.js'
import { positive_int } from './util.js'
const failure = (dbusName, message, extra = {}) => Object.assign(new Error(message), { dbusName }, extra)
const catalog_unit_for = (name, scope) => {
  const found = CATALOG.find((entry) =>
    entry.readyName === name && (entry.readyBus ?? 'session') === scope && entry.name !== DRIVER_NAME
  )
  return found?.name ?? null
}
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : null)
const unit_of = (entry, scope) =>
  nonempty(entry.dominuxService) ?? catalog_unit_for(entry.name, scope)
const no_child_status = () => ({ code: null, signal: null, success: false })
const drain_stream = (stream) => {
  if (stream === null || stream === undefined || typeof stream.lines !== 'function') return
  const loop = async () => {
    for await (const line of stream.lines()) void line
  }
  loop().catch(noop)
}
const drain_child = (child) => {
  drain_stream(child?.stdout)
  drain_stream(child?.stderr)
}
const child_status_of = (child) => {
  if (child === null || child === undefined) return new Promise(() => {})
  return Promise.resolve(child.status).catch(no_child_status)
}
const supervisor_fallback = (error) =>
  error !== null && typeof error === 'object' &&
  (error.code === 'not-running' || error.code === 'unknown-unit' || error.errno === 2)
const supervisor_error = (error) => {
  if (error?.code === 'permission-denied') {
    return failure(ERROR_NAMES.SpawnPermissionsInvalid, `activation denied: ${error.message}`)
  }
  if (error?.code === 'timeout') return failure(ERROR_NAMES.NoReply, error.message)
  if (error?.code === 'unknown-unit') return failure(ERROR_NAMES.SpawnServiceNotFound, error.message)
  return failure(ERROR_NAMES.SpawnFailed, error?.message ?? 'supervisor activation failed', { cause: error })
}
const exec_error = (error) =>
  failure(ERROR_NAMES.SpawnExecFailed, `cannot execute activated service: ${error.message}`, { cause: error })
const child_failure = (
  name,
  status,
) => (status?.signal
  ? failure(ERROR_NAMES.SpawnChildSignaled, `service ${name} was killed by ${status.signal}`)
  : failure(
    ERROR_NAMES.SpawnChildExited,
    `service ${name} exited before acquiring its name (code ${status?.code ?? 'unknown'})`,
  ))
export const create_activator = (options = {}) => {
  const scope = options.scope === 'system' ? 'system' : 'session'
  const registry = options.registry ?? null
  const backend = options.backend ?? 'auto'
  const timeout_ms = positive_int(options.timeout_ms, DEFAULT_ACTIVATION_TIMEOUT_MS)
  const runtime = options.runtime ?? ''
  const socket_path = options.socket_path ?? ''
  const control_socket = options.control_socket ?? (runtime === '' ? null : `${runtime}/service.sock`)
  const allow_exec = options.allow_exec === true || (options.allow_exec !== false && scope !== 'system')
  const spawn = options.spawn ?? spawn_activated
  const connect = options.connect_control ?? connect_control
  const clock = options.clock ?? (() => Date.now())
  const log = typeof options.log === 'function' ? options.log : noop
  const has_owner = options.has_owner ?? (() => false)
  const in_flight = new Map()
  const default_wait = async (name, limit_ms) => {
    if (has_owner(name)) return true
    if (limit_ms > 0) await attempt(() => waitAny([], { timeout: Math.max(1, Math.ceil(limit_ms)) }))
    return has_owner(name)
  }
  const wait_for_name = options.wait_for_name ?? default_wait
  const activation_env = () => {
    const supplied = typeof options.activation_env === 'function' ? options.activation_env() : options.activation_env
    const entries = supplied instanceof Map ? [...supplied.entries()] : Object.entries(supplied ?? {})
    return Object.fromEntries(
      entries.filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)]),
    )
  }
  const bus_address = () => nonempty(options.address) ?? (socket_path === '' ? null : `unix:path=${socket_path}`)
  const service_env = (entry) => {
    const address = bus_address()
    const env = {
      ...activation_env(),
      ...(runtime === '' ? {} : { DOMINUX_RUNTIME_DIR: runtime }),
      DOMINUX_SCOPE: scope,
    }
    if (address !== null) env[scope === 'system' ? 'DBUS_SYSTEM_BUS_ADDRESS' : 'DBUS_SESSION_BUS_ADDRESS'] = address
    if (entry?.user) env.DBUS_ACTIVATED_USER = entry.user
    return env
  }
  const check_owned = async (name, started_at) => {
    const remaining = timeout_ms - (clock() - started_at)
    if (remaining <= 0) return false
    return attempt_or(() => wait_for_name(name, remaining), false)
  }
  const start_supervisor = async (entry, unit) => {
    if (typeof control_socket !== 'string' || control_socket === '') {
      return failure(ERROR_NAMES.SpawnServiceNotFound, `service ${entry.name} has no supervisor control socket`)
    }
    const client = await attempt(() => connect(control_socket, { timeout_ms }))
    if (client instanceof Error) return supervisor_fallback(client) ? client : supervisor_error(client)
    const started_at = clock()
    try {
      const result = await attempt(() => client.start(unit, { timeout_ms }))
      if (result instanceof Error) return supervisor_fallback(result) ? result : supervisor_error(result)
      if (!await check_owned(entry.name, started_at)) {
        return failure(ERROR_NAMES.NoReply, `service ${entry.name} did not acquire its name after start`)
      }
      return { ok: true, status: 'started' }
    } finally {
      await attempt(() => client.close())
    }
  }
  const start_exec = async (entry) => {
    if (!allow_exec) {
      return failure(ERROR_NAMES.SpawnPermissionsInvalid, `direct exec activation is disabled for ${entry.name}`)
    }
    if (!Array.isArray(entry.argv) || entry.argv.length === 0) {
      return failure(ERROR_NAMES.SpawnExecFailed, `service ${entry.name} has no Exec argv`)
    }
    const spawn_options = { ...(options.spawn_options ?? {}), piped: false }
    const child = await attempt(() =>
      spawn({ argv: entry.argv, env: service_env(entry), cwd: '' }, spawn_options)
    )
    if (child instanceof Error || child === null || child === undefined) {
      return exec_error(child instanceof Error ? child : new Error('spawn returned no child'))
    }
    drain_child(child)
    const owned = attempt(() => wait_for_name(entry.name, timeout_ms))
      .then((value) => ({ kind: value === true ? 'owned' : 'timeout' }))
    const exited = child_status_of(child).then((status) => ({ kind: 'exited', status }))
    const outcome = await Promise.race([owned, exited])
    if (outcome.kind === 'owned') return { ok: true, status: 'started' }
    if (outcome.kind === 'exited') return child_failure(entry.name, outcome.status)
    await attempt(() => child.kill?.('SIGTERM'))
    return failure(ERROR_NAMES.NoReply, `activation of service ${entry.name} timed out after ${timeout_ms}ms`)
  }
  const start_backend = async (entry) => {
    if (backend === 'none') return failure(ERROR_NAMES.ServiceUnknown, `activation is disabled for ${entry.name}`)
    if (backend === 'exec') return start_exec(entry)
    const unit = unit_of(entry, scope)
    if (backend === 'supervisor') {
      if (unit === null) return failure(ERROR_NAMES.SpawnServiceNotFound, `no supervisor unit for ${entry.name}`)
      return start_supervisor(entry, unit)
    }
    if (unit !== null) {
      const result = await start_supervisor(entry, unit)
      if (!supervisor_fallback(result)) return result
      log(`supervisor activation unavailable for ${entry.name}`, { reason: result.message })
    }
    return start_exec(entry)
  }
  const run_start = async (entry) => {
    if (has_owner(entry.name)) return { ok: true, status: 'running' }
    const result = await start_backend(entry)
    return result instanceof Error ? result : { ok: true, status: result.status ?? 'started' }
  }
  const unknown_name = (name) =>
    failure(ERROR_NAMES.ServiceUnknown, `The name ${name} was not provided by any .service files`)
  const activation_failure = (error) =>
    failure(ERROR_NAMES.SpawnFailed, error?.message ?? 'activation failed', { cause: error })
  const start = (name) => {
    const entry = registry === null ? null : registry.get(name)
    if (entry === null || entry === undefined) return Promise.resolve(unknown_name(name))
    if (has_owner(name)) return Promise.resolve({ ok: true, status: 'running' })
    const existing = in_flight.get(name)
    if (existing !== undefined) return existing
    const task = run_start(entry).catch(activation_failure)
    const tracked = task.finally(() => {
      if (in_flight.get(name) === tracked) in_flight.delete(name)
    })
    in_flight.set(name, tracked)
    return tracked
  }
  return {
    scope,
    backend,
    timeout_ms,
    start,
    service_env,
    reload: async () => {
      if (registry === null) return null
      await registry.reload()
      return null
    },
    get in_flight() {
      return in_flight.size
    },
    names: () => (registry === null ? [] : registry.names()),
    has: (name) => (registry !== null && registry.has(name)),
    get: (name) => (registry === null ? null : registry.get(name)),
  }
}
