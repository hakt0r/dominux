import { env } from 'rt:io'
import { onSignal, SIG } from 'rt:os'
import { effect } from 'rt:signals'
import { notify as systemd_notify } from 'rt:systemd'
import { WORKERS } from '../subsystems/index.js'
import { listener_map, listen_fds } from './activation.js'

const ENV_KEYS = Object.freeze([
  'DOMINUX_SERVICE', 'DOMINUX_SCOPE', 'DOMINUX_RUNTIME_DIR', 'DOMINUX_SERVICE_STATE_DIR',
  'DOMINUX_SESSION_ID', 'DOMINUX_STANDALONE', 'DOMINUX_ACTIVATION', 'DOMINUX_LISTEN_FDS',
  'DOMINUX_LISTEN_NAMES', 'NOTIFY_SOCKET', 'LISTEN_FDS', 'LISTEN_FDNAMES', 'LISTEN_PID',
])

const the_error = (error) => error
const as_zero = () => 0

const read_var = (key, options) => {
  if (options.env !== undefined && options.env !== null) {
    return Object.hasOwn(options.env, key) ? options.env[key] : null
  }
  return env(key)
}

const read_env = (options) =>
  Object.fromEntries(ENV_KEYS.map((key) => [key, read_var(key, options)]).filter(([, value]) => value !== null && value !== undefined))

const sanitize_status = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').slice(0, 1024)

const make_notify = (env_map, options) => {
  const send = (state) => {
    if (typeof options.notify === 'function') return options.notify(state)
    if (!env_map.NOTIFY_SOCKET) return null
    return Promise.resolve().then(() => systemd_notify(state)).catch(the_error)
  }
  return {
    ready: () => send({ ready: true }),
    status: (text) => send({ status: sanitize_status(text) }),
    stopping: () => send({ stopping: true }),
    watchdog: () => send({ watchdog: true }),
  }
}

const default_signals = (on_stop) => {
  const interrupt = onSignal(SIG.SIGINT)
  const terminate = onSignal(SIG.SIGTERM)
  const stop_effect = effect(() => {
    if (interrupt.value > 0 || terminate.value > 0) on_stop()
  })
  return () => {
    stop_effect()
    interrupt.dispose?.()
    terminate.dispose?.()
  }
}

const build_context = async (name, env_map, options) => {
  const runtime = env_map.DOMINUX_RUNTIME_DIR
  const state = env_map.DOMINUX_SERVICE_STATE_DIR
  if (typeof runtime !== 'string' || runtime === '') return new Error('DOMINUX_RUNTIME_DIR is not set')
  if (typeof state !== 'string' || state === '') return new Error('DOMINUX_SERVICE_STATE_DIR is not set')
  const fds = await listen_fds(env_map, options)
  const by_name = listener_map(fds)
  const controller = new AbortController()
  const notify = make_notify(env_map, options)
  const service_env = { ...env_map, DOMINUX_SERVICE: env_map.DOMINUX_SERVICE ?? name, DOMINUX_SCOPE: env_map.DOMINUX_SCOPE ?? 'session' }
  const log = (message, fields) => {
    const tail = fields === undefined ? '' : ` ${JSON.stringify(fields)}`
    console.error(`${name}: ${message}${tail}`)
  }
  const ctx = {
    env: service_env,
    runtime,
    state,
    log,
    listen: (socket_name) => {
      if (fds.source === 'none') return null
      const fd = by_name.get(socket_name)
      if (fd === undefined) {
        const error = new Error(`missing activated socket ${socket_name}`)
        error.exitCode = 2
        throw error
      }
      return fd
    },
    listen_fds: fds.count,
    ready: notify.ready,
    status: notify.status,
    stopping: notify.stopping,
    watchdog: notify.watchdog,
    signal: controller.signal,
  }
  return { ctx, abort: () => controller.abort() }
}

export const worker_exit_code = (error) => {
  const code = error?.exitCode ?? error?.code
  if (code === 75 || code === 2) return code
  return 1
}

const report_worker_error = (name, error) => {
  if (error === undefined || error === null) return 0
  console.error(`dominux: service ${name} failed: ${error?.message ?? String(error)}`)
  return worker_exit_code(error)
}

export const run_worker = async (name, options = {}) => {
  if (typeof name !== 'string' || name === '') {
    console.error('dominux: service exec needs a name')
    return 2
  }
  const worker = typeof options.worker === 'function'
    ? options.worker
    : options.workers && typeof options.workers[name] === 'function'
      ? options.workers[name]
      : Object.hasOwn(WORKERS, name) ? WORKERS[name] : null
  if (worker === null) {
    console.error(`dominux: unknown service worker ${name}`)
    return 2
  }
  const env_map = read_env(options)
  const built = await build_context(name, env_map, options)
  if (built instanceof Error) {
    console.error(`dominux: ${built.message}`)
    return 2
  }
  let aborting = false
  const stop = () => {
    if (aborting) return
    aborting = true
    built.ctx.stopping()
    built.abort()
  }
  const uninstall = (options.install_signals ?? default_signals)(stop)
  const result = await Promise.resolve()
    .then(() => worker(built.ctx))
    .then(as_zero, (error) => report_worker_error(name, error))
  if (typeof uninstall === 'function') uninstall()
  return result
}

export const run_exec = (argv = [], options = {}) => run_worker(argv[0], options)
