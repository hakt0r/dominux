// run_mesh — the mesh service worker. Loads user config, starts the TCP
// listener and session manager, serves mesh/control (inherited fd or a
// standalone bind), signals readiness and cleans up on SIGTERM.

import { env } from 'rt:io'
import { validate_config, load_config, mesh_config_path } from '../../mesh/config.js'
import { create_manager } from '../../mesh/manager.js'
import { control_path, create_control_server } from '../../mesh/control.js'
import { prepare_x_adapters } from '../../mesh/service.js'
import { create_x_runtime } from '../../mesh/runtime.js'

const the_error = (error) => error
const the_noop = () => {}
const MANAGER_KEYS = Object.freeze([
  'ops', 'source', 'proxy', 'input', 'clipboard', 'port', 'listen', 'backlog',
  'connection', 'source_connection', 'proxy_connection', 'inject_connection',
  'source_options', 'proxy_options', 'inject_options', 'depth', 'transport', 'proxy_id_start',
  'connect_timeout_ms', 'max_queue_bytes', 'random', 'subtle', 'seen_nonces', 'log',
  'x_clipboard', 'x_clipboard_options', 'input_forwarder', 'input_forwarder_options',
  'input_forwarder_connection', 'proxy_backend', 'clipboard', 'clipboard_bridge_options',
  'mdns', 'mdns_transport', 'mdns_options', 'mdns_port',
])

const wait_signal = (signal) => {
  if (signal?.aborted === true) return Promise.resolve()
  if (typeof signal?.addEventListener !== 'function') return new Promise(the_noop)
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
  if (handle.runtime !== null) await Promise.resolve(handle.runtime.stop?.()).catch(the_noop)
  if (handle.control !== null) await Promise.resolve(handle.control.close()).catch(the_noop)
  if (handle.manager !== null) await Promise.resolve(handle.manager.stop?.()).catch(the_noop)
  if (handle.x !== null) await Promise.resolve(handle.x.close?.()).catch(the_noop)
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
  const prepared = options.manager === undefined || options.manager === null
    ? await prepare_x_adapters({
      ctx, options, config, manager_options: manager_options_of(options),
      log: (kind, fields) => { if (log !== null) log(kind, fields) },
    })
    : { manager_options: manager_options_of(options), x: null, clipboard_adapter: null, roles: [] }
  if (prepared instanceof Error) return prepared
  const manager = options.manager ?? create_manager({ ...prepared.manager_options, config })
  if (manager instanceof Error) {
    if (prepared.x !== null) await Promise.resolve(prepared.x.close?.()).catch(the_noop)
    return manager
  }
  const started = await Promise.resolve().then(() => manager.start?.()).catch(the_error)
  if (started instanceof Error || started?.ok === false) {
    await Promise.resolve(manager.stop?.()).catch(the_noop)
    if (prepared.x !== null) await Promise.resolve(prepared.x.close?.()).catch(the_noop)
    return started instanceof Error ? started : new Error(started.errors?.join('; ') ?? 'mesh: listener failed')
  }
  const fd = control_fd_of(ctx, options)
  const path = options.control_path ?? (runtime !== null && runtime !== '' ? control_path(runtime) : null)
  const control_options = {
    ops: options.transport_ops ?? options.ops,
    manager,
    handler: options.handler,
  }
  if (fd !== null) control_options.fd = fd
  if (path !== null) control_options.path = path
  if (control_options.ops === undefined) delete control_options.ops
  const control = await create_control_server(control_options)
  if (control instanceof Error) {
    await Promise.resolve(manager.stop?.()).catch(the_noop)
    if (prepared.x !== null) await Promise.resolve(prepared.x.close?.()).catch(the_noop)
    return control
  }
  let pump = null
  const has_loop = prepared.x !== null || options.start_loop === true || options.loop_interval_ms !== undefined
  if (has_loop && options.loop !== false) {
    pump = create_x_runtime({
      manager,
      connections: prepared.x?.connections ?? {},
      options: {
        interval_ms: options.loop_interval_ms,
        ...(options.runtime_options ?? {}),
      },
      log: (kind, fields) => { if (log !== null) log(kind, fields) },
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
