// connect — resolves a local X display/socket from service options or the
// session environment and opens real rt:x11 client connections with cookie
// auth. Pure endpoint/mapping helpers stay injectable for tests.

import { connect } from 'rt:x11'
import { load_shim } from '../backend/shim.js'

const DISPLAY_LIKE = /^(?:unix\/)?(?:[^:/\s]*):\d+(?:\.\d+)?$/
const SOCKET_PATH = /^\/.+/
const X_SOCKET_PATH = /\/X\d+$/
const the_error = (error) => error

export const env_reader = (source) => {
  if (typeof source === 'function') return source
  if (source !== null && typeof source === 'object') {
    return (key) => (Object.hasOwn(source, key) ? source[key] : undefined)
  }
  return () => undefined
}

const clean = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

const display_like = (value) => DISPLAY_LIKE.test(value)
const socket_like = (value) => SOCKET_PATH.test(value) && !value.endsWith('.json')
const x_socket_like = (value) => SOCKET_PATH.test(value) && X_SOCKET_PATH.test(value)

const endpoint_of_display = (display, source) => {
  if (socket_like(display)) return { display: null, socket: display, label: display, source }
  return { display, socket: null, label: display, source }
}

export const resolve_x_endpoint = ({
  env: env_source, display, socket, config, allow_config = true,
} = {}) => {
  const read_env = env_reader(env_source)
  const explicit_socket = clean(socket)
  if (explicit_socket !== null) return { display: null, socket: explicit_socket, label: explicit_socket, source: 'option' }
  const explicit_display = clean(display)
  if (explicit_display !== null) return endpoint_of_display(explicit_display, 'option')
  for (const key of ['DOMINUX_MESH_SOCKET', 'DOMINUX_X11_SOCKET']) {
    const value = clean(read_env(key))
    if (value !== null) return { display: null, socket: value, label: value, source: 'env' }
  }
  for (const key of ['DOMINUX_MESH_DISPLAY', 'DISPLAY']) {
    const value = clean(read_env(key))
    if (value !== null && (display_like(value) || socket_like(value))) return endpoint_of_display(value, 'env')
  }
  const dominux = clean(read_env('DOMINUX_DISPLAY'))
  if (dominux !== null && (display_like(dominux) || x_socket_like(dominux))) {
    return endpoint_of_display(dominux, 'env')
  }
  if (allow_config && Array.isArray(config?.displays) && config.displays.length > 0) {
    const configured = clean(config.displays[0])
    if (configured !== null) return endpoint_of_display(configured, 'config')
  }
  return null
}

export const resolve_xauthority = ({ env: env_source, xauthority } = {}) => {
  const explicit = clean(xauthority)
  if (explicit !== null) return explicit
  const read_env = env_reader(env_source)
  for (const key of ['XAUTHORITY', 'DOMINUX_MESH_XAUTHORITY']) {
    const value = clean(read_env(key))
    if (value !== null) return value
  }
  return null
}

const endpoint_options = (endpoint) =>
  endpoint.socket !== null
    ? { socket: endpoint.socket }
    : endpoint.display !== null ? { display: endpoint.display } : {}

const close_connections = async (connections) => {
  const unique = [...new Set(Object.values(connections).filter((value) => value !== null && value !== undefined))]
  for (const connection of unique) {
    if (typeof connection.close === 'function') await Promise.resolve().then(() => connection.close()).catch(the_error)
  }
}

const connection_shim = async (options) => {
  if (options.shim !== undefined) return options.shim
  if (typeof options.load_shim !== 'function' && typeof options.x_connect === 'function') return undefined
  const loader = typeof options.load_shim === 'function' ? options.load_shim : load_shim
  const loaded = await Promise.resolve().then(loader).catch(the_error)
  if (!(loaded instanceof Error)) return loaded
  if (typeof options.x_connect === 'function') return undefined
  return new Error(`mesh x: cannot load the native shim: ${loaded.message}`)
}

export const open_x_connections = async (options = {}) => {
  const roles = Array.isArray(options.roles) ? options.roles : ['source', 'proxy', 'inject', 'clipboard']
  const env_source = options.env
  const endpoint = options.endpoint ?? resolve_x_endpoint({
    env: env_source,
    display: options.display,
    socket: options.socket,
    config: options.config,
    allow_config: options.allow_config !== false,
  })
  if (endpoint === null || endpoint === undefined) {
    return new Error('mesh x: no local display or socket is configured')
  }
  const supplied = options.x_connections ?? options.connections ?? {}
  const shared = options.connection ?? null
  const connector = typeof options.x_connect === 'function' ? options.x_connect : connect
  const xauthority = resolve_xauthority({ env: env_source, xauthority: options.xauthority })
  const read_env = env_reader(env_source)
  const connections = {}
  const opened = []
  const needs_connection = shared === null &&
    roles.some((role) => !(supplied[role] !== undefined && supplied[role] !== null))
  const shim = needs_connection ? await connection_shim(options) : undefined
  if (shim instanceof Error) return shim
  for (const role of roles) {
    if (supplied[role] !== undefined && supplied[role] !== null) {
      connections[role] = supplied[role]
      continue
    }
    if (shared !== null) {
      connections[role] = shared
      continue
    }
    const role_options = typeof options.per_role_options === 'function' ? options.per_role_options(role) ?? {} : {}
    const request = {
      ...endpoint_options(endpoint),
      ...(xauthority === null ? {} : { xauthority }),
      ...(options.auth === undefined ? {} : { auth: options.auth }),
      ...(shim === undefined ? {} : { shim }),
      ...(options.read_file === undefined ? {} : { read_file: options.read_file }),
      ...(typeof options.env === 'function' ? { env: options.env } : { env: read_env }),
      ...(options.connect_options ?? {}),
      ...role_options,
      role,
    }
    if (options.require_auth === true) request.require_auth = true
    const connection = await Promise.resolve().then(() => connector(request)).catch(the_error)
    if (connection instanceof Error) {
      await close_connections(connections)
      return new Error(`mesh x connection ${role}: ${connection.message}`)
    }
    if (connection === null || connection === undefined ||
        typeof connection.send !== 'function' || typeof connection.roundtrip !== 'function') {
      await close_connections(connections)
      return new Error(`mesh x connection ${role}: the connection needs send() and roundtrip()`)
    }
    connections[role] = connection
    opened.push(connection)
  }
  return {
    ok: true,
    endpoint,
    roles: [...roles],
    connections,
    opened,
    xauthority,
    close: async () => {
      for (const connection of opened) {
        if (typeof connection.close === 'function') await Promise.resolve().then(() => connection.close()).catch(the_error)
      }
      for (const role of roles) {
        const connection = connections[role]
        if (connection !== undefined && !opened.includes(connection) && typeof connection.close === 'function') {
          await Promise.resolve().then(() => connection.close()).catch(the_error)
        }
      }
    },
  }
}
