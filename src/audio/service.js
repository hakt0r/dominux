// service — builds the Pulse sound server from injected engine and transport.

import { default_config, normalize_config } from './config.js'
import { create_engine, engine_mode } from './engine.js'
import { new_cookie } from './pulse/auth.js'
import { create_memory_transport } from './transport.js'
import { handle_control, handle_control_line } from './control.js'
import { service_snapshot } from './model.js'
import { create_state_for_engine } from './service/state.js'
import { cleanup_connection, run_loop, stop_service, tick } from './service/loop.js'
import { create_control_socket, listen_control } from './service/control_socket.js'
import { rescan_engine } from './service/devices.js'
import { suspend_idle } from './service/idle.js'
import { create_hotplug } from './hotplug.js'
import { create_pw_server } from './pw/server.js'
import { connect_bluez_bus, create_bt_a2dp } from './bt_a2dp.js'

export { connect_bluez_bus }

const the_error = (error) => error
const DEFAULT_UID = 1000
const DEFAULT_POLL_MS = 20
const DEFAULT_SHM_SIZE = 65536
const DEFAULT_LIMITS = Object.freeze({
  accept_per_tick: 8,
  reads_per_client: 4,
  read_chunk: 65536,
  read_budget: 262144,
  write_chunk: 65536,
  max_outbox: 262144,
  max_clients: 128,
})

const random_bytes = (count) => {
  const bytes = new Uint8Array(count)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

const resolve_cookie = (options) => {
  const given = options.cookie ?? options.auth_cookie
  if (given instanceof Uint8Array) {
    return given.length === 256 ? given.slice() : new Error('audio: auth cookie must be 256 bytes')
  }
  const cookie = new_cookie(random_bytes)
  return cookie instanceof Error ? new Error(`audio: cannot create auth cookie: ${cookie.message}`) : cookie
}

const listen_all = async (service, options) => {
  const names = options.listeners ?? ['pulse', 'pipewire']
  const protocols = service.config.protocols ?? default_config().protocols
  for (const name of names) {
    const kind = name === 'pipewire' ? 'pipewire' : 'pulse'
    if (protocols[kind] === false) continue
    if (typeof service.transport.listen !== 'function') continue
    const result = await Promise.resolve()
      .then(() => service.transport.listen(name, {
        kind,
        fd: options.fds?.[name] ?? null,
        path: options.paths?.[name] ?? null,
        mode: 0o600,
      }))
      .catch(the_error)
    if (result instanceof Error || result === null || result === undefined) {
      const message = result instanceof Error ? result.message : `listener ${name} was not created`
      service.degraded = service.degraded === '' ? message : `${service.degraded}; ${message}`
      service.log(`listen ${name} unavailable: ${message}`)
      continue
    }
    service.listeners.push({ name, kind, id: result })
  }
}

const bt_bus_request = (options) => {
  const bt = options.bt ?? {}
  const explicit = options.bt_bus ?? bt.bus
  if (explicit === false) return { mode: 'none' }
  if (explicit !== undefined && explicit !== null && explicit !== true) return { mode: 'bus', bus: explicit }
  if (explicit === true || bt.connect === true || options.bt_connect === true) return { mode: 'connect' }
  return { mode: 'none' }
}

const open_bt_bus = async (options) => {
  const requested = bt_bus_request(options)
  if (requested.mode === 'none') return null
  if (requested.mode === 'bus') return Promise.resolve().then(() => requested.bus).catch(the_error)
  const connect = options.connect_bluez_bus ?? options.bt_connect ?? options.bt_connect_fn ?? options.bt?.connect_fn ?? null
  return connect_bluez_bus({
    ...(options.bt_bus_options ?? {}),
    ...(typeof connect === 'function' ? { connect } : {}),
  })
}

const status_line = (service) => {
  if (service.degraded !== '') return `pulse degraded: ${service.degraded}`
  const sinks = service.state.sinks.size
  const sources = service.state.sources.size
  const clients = service.connections.length
  return `pulse ready; ${sinks} sinks; ${sources} sources; ${clients} clients`
}

export const create_service = async (options = {}) => {
  const config = normalize_config(options.config ?? {})
  const cookie = resolve_cookie(options)
  if (cookie instanceof Error) return cookie
  const mode = engine_mode({
    engine: options.engine,
    engine_mode: options.engine_mode,
    engine_kind: options.engine_kind,
    env: options.env,
    get_env: options.get_env,
  })
  const prefer_native = options.prefer_native === undefined ? mode !== 'fake' : options.prefer_native
  const engine_options = options.engine_options ?? {}
  const engine = await create_engine({
    ...engine_options,
    engine: options.engine ?? engine_options.engine,
    prefer_native,
    connect_native: options.connect_native ?? engine_options.connect_native,
    fallback_fake: options.fallback_fake,
    config,
    env: options.env ?? engine_options.env,
    engine_mode: options.engine_mode ?? options.engine_kind ?? engine_options.engine_mode,
    get_env: options.get_env ?? engine_options.get_env,
    sinks: options.sinks,
    sources: options.sources,
    devices: options.devices,
    levels: options.levels,
    next_stream_id: options.next_stream_id,
    default_sink: options.default_sink,
    default_source: options.default_source,
  }).catch(the_error)
  if (engine instanceof Error) return engine
  const started = typeof engine.start === 'function'
    ? await Promise.resolve().then(() => engine.start(config)).catch(the_error)
    : null
  const start_error = started instanceof Error ? started.message : ''
  const state = await create_state_for_engine(engine, {
    config,
    env: options.env ?? {},
    engine,
    random: options.random,
    server_cookie: options.server_cookie,
    server_name: options.server_name,
    server_version: options.server_version,
    user: options.user,
    host: options.host,
    default_sink: options.default_sink,
    default_source: options.default_source,
  })
  if (state instanceof Error) {
    if (typeof engine.stop === 'function') {
      await Promise.resolve().then(() => engine.stop()).catch(the_error)
    }
    return state
  }
  const transport = options.transport ?? create_memory_transport({ peer_uid: options.uid ?? DEFAULT_UID })
  const logger = typeof options.log === 'function' ? options.log : () => {}
  const shm_supported = options.shm !== false && options.memfd !== false &&
    typeof engine.create_shm === 'function' && engine.memfd !== false
  const service = {
    kind: 'dominux-audio',
    config,
    state,
    engine,
    transport,
    limits: { ...DEFAULT_LIMITS, ...(options.limits ?? {}) },
    log: logger,
    now: typeof options.now === 'function' ? options.now : () => Date.now(),
    poll_ms: Number.isInteger(options.poll_ms) ? options.poll_ms : DEFAULT_POLL_MS,
    auth_cookie: cookie,
    uid: Number.isInteger(options.uid) ? options.uid : DEFAULT_UID,
    anonymous: options.anonymous === true,
    shm_enabled: shm_supported,
    memfd_enabled: shm_supported,
    shm_size: Number.isInteger(options.shm_size) ? options.shm_size : DEFAULT_SHM_SIZE,
    listeners: [],
    connections: [],
    next_connection: 1,
    stopped: false,
    state_dirty: false,
    restore: { streams: {} },
    idle_activity: new Map(),
    idle_suspended: new Set(),
    hotplug: options.hotplug === false ? null : (options.hotplug ?? create_hotplug({
      interval_ms: options.hotplug_interval_ms,
      scan: options.hotplug_scan,
      io: options.hotplug_io,
      root: options.hotplug_root,
    })),
    control_socket: create_control_socket(),
    degraded: [options.degraded, start_error].filter((part) => typeof part === 'string' && part !== '').join('; '),
  }
  service.created_at = service.now()
  const pw = await create_pw_server(service, {
    paths: options.paths,
    log: logger,
    memory: options.pw_memory,
  }).catch(the_error)
  if (pw instanceof Error) {
    service.pw = null
    service.degraded = service.degraded === '' ? `pipewire: ${pw.message}` : `${service.degraded}; pipewire: ${pw.message}`
  } else {
    service.pw = pw
  }
  service.rescan = () => rescan_engine(service)
  const bt_bus = await open_bt_bus(options).catch(the_error)
  if (bt_bus instanceof Error) {
    service.degraded = service.degraded === ''
      ? `bluetooth: ${bt_bus.message}`
      : `${service.degraded}; bluetooth: ${bt_bus.message}`
  }
  service.bt_audio = create_bt_a2dp({
    service,
    bus: bt_bus instanceof Error ? null : bt_bus,
    adapter_path: options.bt?.adapter_path,
    policy: options.bt?.policy,
    log: logger,
    close_fd: options.bt?.close_fd,
    capabilities: options.bt?.capabilities,
  })
  const bt_started = await service.bt_audio.start().catch(the_error)
  if (bt_started instanceof Error) {
    service.degraded = service.degraded === '' ? `bluetooth: ${bt_started.message}` : `${service.degraded}; bluetooth: ${bt_started.message}`
  }
  service.suspend_idle = (now) => suspend_idle(service, now ?? service.now())
  await listen_all(service, options)
  await listen_control(service, options)
  service.tick = () => tick(service)
  service.run = (signal) => run_loop(service, signal)
  service.stop = () => stop_service(service)
  service.snapshot = () => service_snapshot(service)
  service.control = (request) => handle_control(service, request)
  service.control_line = (line) => handle_control_line(service, line)
  service.status = () => status_line(service)
  service.close_connection = (record) => cleanup_connection(service, record)
  service.hotplug_scan = () => service.hotplug === null ? null : service.hotplug.poll(service, service.now())
  return service
}
