import { chmod, env as runtime_env, mkdir, readFile, stat, writeFile } from 'rt:io'
import { cookie_path, new_cookie } from '../../audio/pulse/auth.js'
import { load_config, validate_config } from '../../audio/config.js'
import { apply_persisted_state, load_persisted_state, save_persisted_state } from '../../audio/persistence.js'
import { create_service } from '../../audio/service.js'
import { create_shim_transport } from '../../audio/shim_transport.js'
import { create_memory_transport } from '../../audio/transport.js'

const DEFAULT_UID = 1000
const COOKIE_MODE = 0o600
const COOKIE_BYTES = 256

const the_error = (error) => error
const the_null = () => null
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : null)
const random_bytes = (count) => {
  const bytes = new Uint8Array(count)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

const read_var = (ctx, key) => {
  const from_ctx = ctx.env?.[key]
  if (from_ctx !== undefined && from_ctx !== null) return String(from_ctx)
  return runtime_env(key)
}

const worker_env = (ctx) => ({
  ...(ctx.env ?? {}),
  DOMINUX_AUDIO_ENGINE: read_var(ctx, 'DOMINUX_AUDIO_ENGINE'),
  HOME: read_var(ctx, 'HOME'),
  XDG_CONFIG_HOME: read_var(ctx, 'XDG_CONFIG_HOME'),
  PULSE_COOKIE: read_var(ctx, 'PULSE_COOKIE'),
  USER: read_var(ctx, 'USER'),
  HOSTNAME: read_var(ctx, 'HOSTNAME'),
})

const read_self_uid = async () => {
  const text = await Promise.resolve()
    .then(() => readFile('/proc/self/status', { encoding: 'utf8' }))
    .catch(the_null)
  if (typeof text !== 'string') return DEFAULT_UID
  const match = /^Uid:\s+(\d+)/m.exec(text)
  return match === null ? DEFAULT_UID : Number.parseInt(match[1], 10)
}

const default_cookie_io = Object.freeze({
  stat: (path) => stat(path),
  readFile: (path) => readFile(path),
  writeFile: (path, bytes) => writeFile(path, bytes),
  mkdir: (path) => mkdir(path),
  chmod: (path, mode) => chmod(path, mode),
})

const parent_path = (path) => {
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '' : path.slice(0, cut)
}

const create_cookie_file = async (io, path, random, log) => {
  const bytes = new_cookie(random)
  if (bytes instanceof Error) {
    log(`cannot create auth cookie: ${bytes.message}`)
    return new_cookie(random_bytes)
  }
  const parent = parent_path(path)
  if (parent !== '' && typeof io.mkdir === 'function') {
    await Promise.resolve().then(() => io.mkdir(parent)).catch(the_error)
  }
  const written = await Promise.resolve().then(() => io.writeFile(path, bytes)).catch(the_error)
  if (written instanceof Error) {
    log(`cannot write auth cookie ${path}: ${written.message}`)
    return bytes
  }
  if (typeof io.chmod === 'function') {
    await Promise.resolve().then(() => io.chmod(path, COOKIE_MODE)).catch(the_error)
  }
  return bytes
}

const load_cookie = async (options, env, log) => {
  const given = options.cookie ?? options.auth_cookie
  if (given instanceof Uint8Array) {
    return given.length === COOKIE_BYTES ? given.slice() : new Error('audio: auth cookie must be 256 bytes')
  }
  const path = cookie_path(env)
  if (path instanceof Error) return new_cookie(options.random ?? random_bytes)
  const io = options.cookie_io ?? default_cookie_io
  const random = options.random ?? random_bytes
  const info = await Promise.resolve().then(() => io.stat(path)).catch(the_null)
  if (info === null || info === undefined) return create_cookie_file(io, path, random, log)
  const raw = await Promise.resolve().then(() => io.readFile(path)).catch(the_error)
  if (raw instanceof Error) {
    log(`cannot read auth cookie ${path}: ${raw.message}; using an ephemeral cookie`)
    return new_cookie(random_bytes)
  }
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(0)
  if (bytes.length !== COOKIE_BYTES) {
    log(`auth cookie ${path} is not ${COOKIE_BYTES} bytes; using an ephemeral cookie`)
    return new_cookie(random_bytes)
  }
  return bytes.slice()
}

const resolve_transport = async (options, ctx, uid, log) => {
  if (options.transport !== undefined && options.transport !== null) {
    const made = typeof options.transport === 'function'
      ? await Promise.resolve().then(() => options.transport({ ctx, uid })).catch(the_error)
      : options.transport
    if (made instanceof Error) {
      log(`injected transport unavailable: ${made.message}; degrading`)
      return { transport: create_memory_transport({ peer_uid: uid }), listeners: [], degraded: made.message }
    }
    return { transport: made, listeners: options.listeners, degraded: null }
  }
  const shim = await create_shim_transport({ shim: options.shim, uid })
  if (shim instanceof Error) {
    log(`shim transport unavailable: ${shim.message}; degrading`)
    return {
      transport: create_memory_transport({ peer_uid: uid }),
      listeners: [],
      degraded: `shim transport unavailable: ${shim.message}`,
    }
  }
  return { transport: shim, listeners: options.listeners, degraded: null }
}

const listener_options = (ctx, options, env) => {
  const runtime = nonempty(ctx.runtime) ?? nonempty(env.DOMINUX_RUNTIME_DIR)
  const fd_of = (name) => {
    if (typeof options.listen === 'function') return options.listen(name)
    if (typeof ctx.listen === 'function') return ctx.listen(name)
    return null
  }
  const pulse_fd = fd_of('pulse')
  const pipewire_fd = fd_of('pipewire')
  const paths = runtime === null
    ? {}
    : {
        pulse: `${runtime}/pulse/native`,
        pipewire: `${runtime}/pipewire-0`,
      }
  const fds = {
    pulse: Number.isInteger(pulse_fd) ? pulse_fd : null,
    pipewire: Number.isInteger(pipewire_fd) ? pipewire_fd : null,
  }
  const activation = nonempty(env.LISTEN_FDS) !== null || env.DOMINUX_ACTIVATION === '1'
  if (activation && (fds.pulse === null || fds.pipewire === null)) {
    return { error: new Error('audio: activation fd missing for declared socket') }
  }
  const control_path = runtime === null ? null : `${runtime}/audio/control`
  return { fds, paths, control_path }
}

const resolve_config = async (options, env) => {
  if (options.config !== undefined) {
    const checked = validate_config(options.config)
    if (!checked.ok) return { ok: false, errors: checked.errors }
    return checked
  }
  return load_config({ env, io: options.config_io })
}

export const run_audio = async (ctx = {}, deps = {}) => {
  const options = deps !== undefined && deps !== null && Object.keys(deps).length > 0 ? deps : (ctx.deps ?? {})
  const log = typeof ctx.log === 'function' ? ctx.log : (message) => console.error(`audio: ${message}`)
  const env = worker_env(ctx)
  const config_result = await resolve_config(options, env)
  if (!config_result.ok) {
    const error = new Error(config_result.errors.join('; '))
    error.exitCode = 2
    throw error
  }
  const uid = Number.isInteger(options.uid) ? options.uid : Number.isInteger(ctx.uid) ? ctx.uid : await read_self_uid()
  const cookie = await load_cookie(options, env, log)
  if (cookie instanceof Error) {
    const error = new Error(cookie.message)
    error.exitCode = 2
    throw error
  }
  const resolved = await resolve_transport(options, ctx, uid, log)
  const endpoints = listener_options(ctx, options, env)
  if (endpoints instanceof Error || endpoints.error instanceof Error) {
    const error = endpoints instanceof Error ? endpoints : endpoints.error
    const failure_error = new Error(error.message)
    failure_error.exitCode = 2
    throw failure_error
  }
  const service = await create_service({
    config: config_result.config,
    engine: options.engine ?? ctx.engine,
    engine_options: options.engine_options,
    prefer_native: options.prefer_native,
    engine_mode: options.engine_mode ?? options.engine_kind,
    connect_native: options.connect_native,
    fallback_fake: options.fallback_fake,
    sinks: options.sinks,
    sources: options.sources,
    devices: options.devices,
    levels: options.levels,
    next_stream_id: options.next_stream_id,
    default_sink: options.default_sink,
    default_source: options.default_source,
    transport: resolved.transport,
    listeners: resolved.listeners ?? undefined,
    fds: endpoints.fds,
    paths: endpoints.paths,
    control_path: options.control_path ?? endpoints.control_path,
    control_fd: options.control_fd,
    env,
    uid,
    cookie,
    server_cookie: options.server_cookie,
    random: options.random,
    anonymous: options.anonymous,
    now: options.now,
    log,
    poll_ms: options.poll_ms,
    limits: options.limits,
    shm: options.shm,
    memfd: options.memfd,
    shm_size: options.shm_size,
    degraded: resolved.degraded ?? options.degraded,
  }).catch(the_error)
  if (service instanceof Error) {
    const error = new Error(`audio worker failed to start: ${service.message}`)
    error.exitCode = options.exit_code ?? 1
    throw error
  }
  const persistence_enabled = options.persistence !== false
  const persisted = persistence_enabled
    ? await load_persisted_state(options, ctx, log)
    : { path: null, state: null, loaded: false }
  if (persisted.loaded) await apply_persisted_state(service, persisted.state, log)
  if (typeof options.on_service === 'function') {
    const seen = await Promise.resolve().then(() => options.on_service(service)).catch(the_error)
    if (seen instanceof Error) {
      await service.stop()
      throw seen
    }
  }
  ctx.status?.(service.status())
  log(service.status())
  ctx.ready?.()
  const signal = ctx.signal ?? options.signal
  await service.run(signal)
  if (persistence_enabled && (persisted.loaded || service.state_dirty === true)) {
    await save_persisted_state(service, options, ctx, log)
  }
  return 0
}
