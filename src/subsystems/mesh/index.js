import { env } from 'rt:io'
import { load_config, mesh_config_path, validate_config } from '../../mesh/config.js'
import { create_manager } from '../../mesh/manager.js'
import { control_path, create_control_server } from '../../mesh/control.js'
import { prepare_x_adapters } from '../../mesh/service.js'
import { create_x_runtime } from '../../mesh/runtime.js'
import { attempt, noop } from '../../async.js'
const MANAGER_KEYS = Object.freeze([
  'ops',
  'source',
  'proxy',
  'input',
  'clipboard',
  'port',
  'listen',
  'backlog',
  'connection',
  'source_connection',
  'proxy_connection',
  'inject_connection',
  'source_options',
  'proxy_options',
  'inject_options',
  'depth',
  'transport',
  'proxy_id_start',
  'connect_timeout_ms',
  'max_queue_bytes',
  'random',
  'subtle',
  'seen_nonces',
  'log',
  'x_clipboard',
  'x_clipboard_options',
  'input_forwarder',
  'input_forwarder_options',
  'input_forwarder_connection',
  'proxy_backend',
  'clipboard_bridge_options',
  'mdns',
  'mdns_transport',
  'mdns_options',
  'mdns_port',
])
const wait_signal = (signal) => {
  if (signal?.aborted === true) return Promise.resolve()
  if (typeof signal?.addEventListener !== 'function') return new Promise(noop)
  return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
}
const read_env = (ctx) => (key) => {
  if (ctx?.env !== null && typeof ctx?.env === 'object' && Object.hasOwn(ctx.env, key)) return ctx.env[key]
  return env(key)
}
const resolve_config = async (ctx, options) => {
  if (options.config !== undefined && options.config !== null && typeof options.config === 'object') {
    const checked = validate_config(options.config)
    return checked.ok ? checked.config : new Error(`mesh config: ${checked.errors.join('; ')}`)
  }
  const path = typeof options.config === 'string'
    ? options.config
    : options.config_path ?? mesh_config_path(read_env(ctx))
  const loaded = await load_config({ path, io: options.config_io })
  if (loaded.ok) return loaded.config
  if (loaded.errors.every((item) => item.startsWith('cannot read'))) {
    const fallback = validate_config({ id: options.id ?? ctx?.env?.DOMINUX_MESH_ID ?? 'dominux' })
    if (fallback.ok) {
      if (typeof ctx?.log === 'function') ctx.log('mesh config missing; using defaults', { path })
      return fallback.config
    }
  }
  return new Error(`mesh config: ${loaded.errors.join('; ')}`)
}
const manager_options_of = (options) => {
  const source = { ...(options.manager_options ?? {}) }
  for (const key of MANAGER_KEYS) {
    if (options[key] !== undefined && source[key] === undefined) source[key] = options[key]
  }
  return source
}
const control_fd_of = (ctx, options) => {
  if (Number.isInteger(options.control_fd)) return options.control_fd
  if (typeof ctx?.listen === 'function') {
    const fd = ctx.listen('control')
    if (Number.isInteger(fd)) return fd
  }
  return null
}
const close_handle = async (handle) => {
  if (handle.closed) return
  handle.closed = true
  if (handle.runtime !== null) await attempt(() => handle.runtime.stop?.()).catch(noop)
  if (handle.control !== null) await attempt(() => handle.control.close()).catch(noop)
  if (handle.manager !== null) await attempt(() => handle.manager.stop?.()).catch(noop)
  if (handle.x !== null) await attempt(() => handle.x.close?.()).catch(noop)
}
const log_fn_of = (ctx, options) => {
  if (typeof options.log === 'function') return options.log
  if (typeof ctx?.log === 'function') return ctx.log
  return null
}
export const start_mesh = async (ctx = {}, options = {}) => {
  const runtime = options.runtime ?? ctx.runtime ?? null
  const config = await resolve_config(ctx, options)
  if (config instanceof Error) return config
  const log = log_fn_of(ctx, options)
  const log_fn = (kind, fields) => {
    if (log !== null) log(kind, fields)
  }
  const prepared = options.manager === undefined || options.manager === null
    ? await prepare_x_adapters({ ctx, options, config, manager_options: manager_options_of(options), log: log_fn })
    : { manager_options: manager_options_of(options), x: null, clipboard_adapter: null, roles: [] }
  if (prepared instanceof Error) return prepared
  const manager = options.manager ?? create_manager({ ...prepared.manager_options, config })
  if (manager instanceof Error) {
    if (prepared.x !== null) await attempt(() => prepared.x.close?.()).catch(noop)
    return manager
  }
  const started = await attempt(() => manager.start?.())
  if (started instanceof Error || started?.ok === false) {
    await attempt(() => manager.stop?.()).catch(noop)
    if (prepared.x !== null) await attempt(() => prepared.x.close?.()).catch(noop)
    return started instanceof Error ? started : new Error(started.errors?.join('; ') ?? 'mesh: listener failed')
  }
  const fd = control_fd_of(ctx, options)
  const path = options.control_path ?? (runtime !== null && runtime !== '' ? control_path(runtime) : null)
  const control_options = { manager, handler: options.handler }
  const ops = options.transport_ops ?? options.ops
  if (ops !== undefined) control_options.ops = ops
  if (fd !== null) control_options.fd = fd
  if (path !== null) control_options.path = path
  const control = await create_control_server(control_options)
  if (control instanceof Error) {
    await attempt(() => manager.stop?.()).catch(noop)
    if (prepared.x !== null) await attempt(() => prepared.x.close?.()).catch(noop)
    return control
  }
  let pump = null
  const has_loop = prepared.x !== null || options.start_loop === true || options.loop_interval_ms !== undefined
  if (has_loop && options.loop !== false) {
    pump = create_x_runtime({
      manager,
      connections: prepared.x?.connections ?? {},
      options: { interval_ms: options.loop_interval_ms, ...(options.runtime_options ?? {}) },
      log: log_fn,
    })
    pump.start()
  }
  const handle = {
    config,
    manager,
    control,
    runtime,
    connections: prepared.x?.connections ?? null,
    x: prepared.x,
    clipboard_adapter: prepared.clipboard_adapter,
    pump,
    path,
    started,
    closed: false,
    close: () => close_handle(handle),
  }
  if (typeof ctx.ready === 'function') ctx.ready()
  return handle
}
export const run_mesh = async (ctx = {}, options = {}) => {
  const handle = await start_mesh(ctx, options)
  if (handle instanceof Error) {
    if (typeof ctx.log === 'function') ctx.log('mesh failed to start', { error: handle.message })
    throw handle
  }
  try {
    await wait_signal(ctx.signal)
  } finally {
    await handle.close()
  }
}
export { wait_signal }
