import { spawn_activated } from '../backend/sock.js'
import { connect_control } from '../service/control.js'
import { CATALOG } from '../../tools/service/catalog/index.js'
import { DRIVER_NAME, ERROR_NAMES } from './errors.js'
import { DEFAULT_ACTIVATION_TIMEOUT_MS } from './limits.js'
import { noop, positive_int } from './util.js'

const the_error = (error) => error
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const ACTIVE_STATUS = 'started'
const RUNNING_STATUS = 'running'

const failure = (dbusName, message, extra = {}) =>
  Object.assign(new Error(message), { dbusName }, extra)

const catalog_unit_for = (name, scope) => {
  const found = CATALOG.find((entry) =>
    entry.readyName === name && (entry.readyBus ?? 'session') === scope && entry.name !== DRIVER_NAME)
  return found?.name ?? null
}

const unit_of = (entry, scope) => {
  if (typeof entry.dominuxService === 'string' && entry.dominuxService !== '') return entry.dominuxService
  const mapped = catalog_unit_for(entry.name, scope)
  if (mapped !== null) return mapped
  return typeof entry.systemdService === 'string' && entry.systemdService !== '' ? entry.systemdService : null
}

const child_status_of = (child) => {
  if (child === null || child === undefined) return new Promise(() => {})
  const status = Promise.resolve(child.status).catch(() => ({ code: null, signal: null, success: false }))
  return status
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

const exec_error = (error) => failure(ERROR_NAMES.SpawnExecFailed, `cannot execute activated service: ${error.message}`, { cause: error })

const child_failure = (name, status) => {
  if (status?.signal) {
    return failure(ERROR_NAMES.SpawnChildSignaled, `service ${name} was killed by ${status.signal}`)
  }
  return failure(ERROR_NAMES.SpawnChildExited, `service ${name} exited before acquiring its name (code ${status?.code ?? 'unknown'})`)
}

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
    const deadline = clock() + limit_ms
    while (clock() < deadline) {
      if (has_owner(name)) return true
      await sleep(10)
    }
    return has_owner(name)
  }
  const wait_for_name = options.wait_for_name ?? default_wait

  const activation_env = () => {
    const supplied = typeof options.activation_env === 'function' ? options.activation_env() : options.activation_env
    const entries = supplied instanceof Map ? [...supplied.entries()] : Object.entries(supplied ?? {})
    return Object.fromEntries(entries.filter(([, value]) => value !== undefined && value !== null).map(([key, value]) => [key, String(value)]))
  }

  const bus_address = () => {
    if (typeof options.address === 'string' && options.address !== '') return options.address
    if (socket_path === '') return null
    return `unix:path=${socket_path}`
  }

  const service_env = (entry) => {
    const address = bus_address()
    const env = {
      ...activation_env(),
      ...(runtime === '' ? {} : { DOMINUX_RUNTIME_DIR: runtime }),
      DOMINUX_SCOPE: scope,
    }
    if (address !== null) {
      if (scope === 'system') env.DBUS_SYSTEM_BUS_ADDRESS = address
      else env.DBUS_SESSION_BUS_ADDRESS = address
    }
    if (entry?.user) env.DBUS_ACTIVATED_USER = entry.user
    return env
  }

  const check_owned = async (name, started_at) => {
    const remaining = timeout_ms - (clock() - started_at)
    if (remaining <= 0) return false
    return Promise.resolve().then(() => wait_for_name(name, remaining)).catch(() => false)
  }

  const start_supervisor = async (entry, unit) => {
    if (typeof control_socket !== 'string' || control_socket === '') {
      return failure(ERROR_NAMES.SpawnServiceNotFound, `service ${entry.name} has no supervisor control socket`)
    }
    const client = await Promise.resolve()
      .then(() => connect(control_socket, { timeout_ms }))
      .catch(the_error)
    if (client instanceof Error) return supervisor_fallback(client) ? client : supervisor_error(client)
    const started_at = clock()
    try {
      const result = await Promise.resolve()
        .then(() => client.start(unit, { timeout_ms }))
        .catch(the_error)
      if (result instanceof Error) return supervisor_fallback(result) ? result : supervisor_error(result)
      if (!await check_owned(entry.name, started_at)) {
        return failure(ERROR_NAMES.NoReply, `service ${entry.name} did not acquire its name after start`)
      }
      return { ok: true, status: ACTIVE_STATUS }
    } finally {
      await Promise.resolve().then(() => client.close()).catch(noop)
    }
  }

  const start_exec = async (entry) => {
    if (!allow_exec) {
      return failure(ERROR_NAMES.SpawnPermissionsInvalid, `direct exec activation is disabled for ${entry.name}`)
    }
    if (!Array.isArray(entry.argv) || entry.argv.length === 0) {
      return failure(ERROR_NAMES.SpawnExecFailed, `service ${entry.name} has no Exec argv`)
    }
    const env = service_env(entry)
    const child = await Promise.resolve()
      .then(() => spawn({ argv: entry.argv, env, cwd: '' }, options.spawn_options ?? {}))
      .catch(the_error)
    if (child instanceof Error || child === null || child === undefined) {
      return exec_error(child instanceof Error ? child : new Error('spawn returned no child'))
    }
    const owned = Promise.resolve()
      .then(() => wait_for_name(entry.name, timeout_ms))
      .then((value) => ({ kind: value === true ? 'owned' : 'timeout' }))
      .catch(() => ({ kind: 'timeout' }))
    const exited = child_status_of(child).then((status) => ({ kind: 'exited', status }))
    const outcome = await Promise.race([owned, exited])
    if (outcome.kind === 'owned') return { ok: true, status: ACTIVE_STATUS }
    if (outcome.kind === 'exited') return child_failure(entry.name, outcome.status)
    await Promise.resolve().then(() => child.kill?.('SIGTERM')).catch(noop)
    return failure(ERROR_NAMES.NoReply, `activation of service ${entry.name} timed out after ${timeout_ms}ms`)
  }

  const start_backend = async (entry) => {
    if (backend === 'none') return failure(ERROR_NAMES.ServiceUnknown, `activation is disabled for ${entry.name}`)
    const unit = unit_of(entry, scope)
    if (backend === 'exec') return start_exec(entry)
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
    if (has_owner(entry.name)) return { ok: true, status: RUNNING_STATUS }
    const result = await start_backend(entry)
    if (result instanceof Error) return result
    return { ok: true, status: result.status ?? ACTIVE_STATUS }
  }

  const start = (name) => {
    if (registry === null) return Promise.resolve(failure(ERROR_NAMES.ServiceUnknown, `The name ${name} was not provided by any .service files`))
    const entry = registry.get(name)
    if (entry === null || entry === undefined) {
      return Promise.resolve(failure(ERROR_NAMES.ServiceUnknown, `The name ${name} was not provided by any .service files`))
    }
    if (has_owner(name)) return Promise.resolve({ ok: true, status: RUNNING_STATUS })
    const existing = in_flight.get(name)
    if (existing !== undefined) return existing
    const task = run_start(entry).catch((error) => failure(ERROR_NAMES.SpawnFailed, error?.message ?? 'activation failed', { cause: error }))
    const tracked = task.finally(() => {
      if (in_flight.get(name) === tracked) in_flight.delete(name)
    })
    in_flight.set(name, tracked)
    return tracked
  }

  const reload = async () => {
    if (registry === null) return null
    await registry.reload()
    return null
  }

  return {
    scope,
    backend,
    timeout_ms,
    start,
    reload,
    service_env,
    get in_flight() {
      return in_flight.size
    },
    names: () => (registry === null ? [] : registry.names()),
    has: (name) => (registry !== null && registry.has(name)),
    get: (name) => (registry === null ? null : registry.get(name)),
  }
}
