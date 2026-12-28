// service — bridges the mesh service env/options to real rt:x11 connections,
// X clipboard selection adapter and the runtime pump. Pure env resolution is
// kept separate so workers and tests can inject their own transports.

import { env as process_env } from 'rt:io'
import { open_x_connections, resolve_x_endpoint, env_reader } from './connect.js'
import { create_x_clipboard_adapter } from './clipboard-bridge.js'

const the_error = (error) => error

const ctx_env_map = (ctx) => {
  if (ctx !== null && ctx !== undefined && ctx.env !== null && typeof ctx.env === 'object') return ctx.env
  return null
}

export const service_x_env = (ctx, options = {}) => {
  if (options.x_env !== undefined && options.x_env !== null) return env_reader(options.x_env)
  const provided = options.env
  const ctx_env = ctx_env_map(ctx)
  const real_worker = ctx_env !== null &&
    (Object.hasOwn(ctx_env, 'DOMINUX_SERVICE') || Object.hasOwn(ctx_env, 'DOMINUX_STANDALONE'))
  const read_process = real_worker || (ctx_env === null && options.connect_x === true)
  return (key) => {
    if (provided !== null && typeof provided === 'object' && Object.hasOwn(provided, key) && provided[key] !== undefined) {
      return provided[key]
    }
    if (typeof provided === 'function') {
      const value = provided(key)
      if (value !== undefined && value !== null) return value
    }
    if (ctx_env !== null && Object.hasOwn(ctx_env, key) && ctx_env[key] !== undefined) return ctx_env[key]
    if (read_process) return process_env(key)
    return undefined
  }
}

export const should_open_x = (ctx, options, config) => {
  if (options.connect_x === false) return false
  if (options.connect_x === true) return true
  if (options.x_connections !== undefined || typeof options.x_connect === 'function' ||
      options.connection !== undefined || options.source_connection !== undefined ||
      options.proxy_connection !== undefined || options.inject_connection !== undefined ||
      typeof options.display === 'string' || typeof options.socket === 'string') {
    return true
  }
  const env_read = service_x_env(ctx, options)
  const endpoint = resolve_x_endpoint({ env: env_read, config })
  return endpoint !== null && (endpoint.source === 'env' || endpoint.source === 'option')
}

const auth_options = (options, config) => {
  const mode = config?.auth
  const auth = options.auth !== undefined ? options.auth : mode === 'none' ? false : undefined
  const require_auth = options.require_auth !== undefined ? options.require_auth : mode === 'cookie' ? true : undefined
  return { ...(auth === undefined ? {} : { auth }), ...(require_auth === undefined ? {} : { require_auth }) }
}

const needed_roles = (manager_options, options) => {
  const roles = []
  const has_source = manager_options.source !== undefined || manager_options.source_connection !== undefined || manager_options.connection !== undefined
  const has_proxy = manager_options.proxy !== undefined || manager_options.proxy_connection !== undefined || manager_options.connection !== undefined
  const has_input = manager_options.input !== undefined || manager_options.inject_connection !== undefined || manager_options.connection !== undefined
  const has_clipboard = manager_options.x_clipboard !== undefined || options.x_clipboard !== undefined ||
    manager_options.clipboard !== undefined
  if (!has_source) roles.push('source')
  if (!has_proxy) roles.push('proxy')
  if (!has_input) roles.push('inject')
  if (!has_clipboard && options.clipboard !== false) roles.push('clipboard')
  return roles
}

export const prepare_x_adapters = async ({ ctx, options = {}, config, manager_options = {}, log = null }) => {
  if (!should_open_x(ctx, options, config)) {
    return { manager_options, x: null, clipboard_adapter: null, roles: [] }
  }
  const env_read = service_x_env(ctx, options)
  const roles = Array.isArray(options.x_roles) ? [...options.x_roles] : needed_roles(manager_options, options)
  if (roles.length === 0) {
    return { manager_options, x: null, clipboard_adapter: null, roles }
  }
  const endpoint = resolve_x_endpoint({
    env: env_read,
    display: options.x_display ?? options.display,
    socket: options.x_socket ?? options.socket,
    config,
  })
  const x = await open_x_connections({
    env: env_read,
    config,
    endpoint,
    roles,
    x_connections: options.x_connections ?? manager_options.x_connections,
    x_connect: options.x_connect,
    connection: options.x_connection ?? manager_options.connection ?? null,
    xauthority: options.xauthority,
    ...auth_options(options, config),
    shim: options.shim,
    load_shim: options.load_shim,
    read_file: options.read_file,
    connect_options: options.connect_options,
    per_role_options: options.per_role_options,
  })
  if (x instanceof Error) return x
  const next = { ...manager_options }
  if (roles.includes('source') && next.source === undefined && next.source_connection === undefined && next.connection === undefined) {
    next.source_connection = x.connections.source
  }
  if (roles.includes('proxy') && next.proxy === undefined && next.proxy_connection === undefined && next.connection === undefined) {
    next.proxy_connection = x.connections.proxy
  }
  if (roles.includes('inject') && next.input === undefined && next.inject_connection === undefined && next.connection === undefined) {
    next.inject_connection = x.connections.inject
  }
  let clipboard_adapter = null
  if (roles.includes('clipboard') && next.x_clipboard === undefined && options.x_clipboard === undefined) {
    const clipboard_options = options.x_clipboard_options ?? manager_options.x_clipboard_options ?? {}
    clipboard_adapter = await create_x_clipboard_adapter(x.connections.clipboard, clipboard_options).catch(the_error)
    if (clipboard_adapter instanceof Error) {
      await Promise.resolve(x.close?.()).catch(the_error)
      return clipboard_adapter
    }
    next.x_clipboard = clipboard_adapter
  } else if (options.x_clipboard !== undefined) {
    next.x_clipboard = options.x_clipboard
  }
  if (log !== null) log('x_connections', { display: x.endpoint?.label ?? null, roles })
  return { manager_options: next, x, clipboard_adapter, roles }
}
