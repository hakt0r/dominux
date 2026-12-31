import { env as runtime_env } from 'rt:io'
import { attempt, noop } from '../../async.js'
import { default_settings, setting_value, settings_snapshot } from './settings.js'
import { portal_xml, request_xml, session_xml } from './introspection.js'
import { retrieve_secret } from './secret.js'
export const PORTAL_NAME = 'org.freedesktop.portal.Desktop'
export const PORTAL_PATH = '/org/freedesktop/portal/desktop'
export const REQUEST_INTERFACE = 'org.freedesktop.portal.Request'
export const SESSION_INTERFACE = 'org.freedesktop.portal.Session'
const REQUEST_PREFIX = `${PORTAL_PATH}/request`
const SESSION_PREFIX = `${PORTAL_PATH}/session`
const SETTINGS_INTERFACE = 'org.freedesktop.portal.Settings'
const NETWORK_INTERFACE = 'org.freedesktop.portal.NetworkMonitor'
const INHIBIT_INTERFACE = 'org.freedesktop.portal.Inhibit'
const POWER_INTERFACE = 'org.freedesktop.portal.PowerProfileMonitor'
const SECRET_INTERFACE = 'org.freedesktop.portal.Secret'
const REGISTRY_INTERFACE = 'org.freedesktop.host.portal.Registry'
const PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties'
const INTROSPECTABLE_INTERFACE = 'org.freedesktop.DBus.Introspectable'
const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'
const UNKNOWN_PROPERTY = 'org.freedesktop.DBus.Error.UnknownProperty'
const READ_ONLY = 'org.freedesktop.DBus.Error.PropertyReadOnly'
const FAILED = 'org.freedesktop.DBus.Error.Failed'
const NOT_FOUND = 'org.freedesktop.portal.Error.NotFound'
const TOKEN = /^[A-Za-z0-9_]+$/
const DEFAULT_NETWORK = Object.freeze({ available: true, metered: false, connectivity: 4 })
const variant = (signature, value) => Object.freeze({ signature, value })
const ROOT_PROPERTIES = new Map([
  [SETTINGS_INTERFACE, new Map([['version', variant('u', 2)]])],
  [NETWORK_INTERFACE, new Map([['version', variant('u', 3)]])],
  [INHIBIT_INTERFACE, new Map([['version', variant('u', 3)]])],
  [POWER_INTERFACE, new Map([['version', variant('u', 1)], ['power-saver-enabled', variant('b', false)]])],
  [SECRET_INTERFACE, new Map([['version', variant('u', 1)]])],
  [REGISTRY_INTERFACE, new Map([['version', variant('u', 1)]])],
])
const OBJECT_PROPERTIES = new Map([
  [REQUEST_INTERFACE, new Map([['version', variant('u', 1)]])],
  [SESSION_INTERFACE, new Map([['version', variant('u', 1)]])],
])
const option_of = (options, key) => {
  if (!(options instanceof Map)) return undefined
  const entry = options.get(key)
  return entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry
}
const token_of = (options, key) => {
  const value = option_of(options, key)
  return typeof value === 'string' && TOKEN.test(value) ? value : null
}
const sender_key = (sender) => String(sender ?? '').replace(/^:/, '').replace(/\./g, '_')
const body_of = (message) => (Array.isArray(message.body) ? message.body : [])
export const create_portal = (options = {}) => {
  const bus = options.bus
  const settings = options.settings ?? default_settings({
    icon_theme: options.icon_theme ?? options.iconTheme,
    env: options.env ?? options.get_env ?? runtime_env,
  })
  const network = { ...DEFAULT_NETWORK, ...(options.network ?? {}) }
  const state = {
    owned: false,
    started: null,
    unsubscribe: null,
    seq: 0,
    apps: new Map(),
    requests: new Map(),
    sessions: new Map(),
  }
  const send = (fields) => Promise.resolve().then(() => bus.send(fields)).catch(noop)
  const emit = (fields) => Promise.resolve().then(() => bus.emit(fields)).catch(noop)
  const reply = (message, signature, body) =>
    send({ type: 'method_return', destination: message.sender, replySerial: message.serial, signature, body })
  const reply_error = (message, errorName, text = errorName) =>
    send({
      type: 'error',
      destination: message.sender,
      replySerial: message.serial,
      errorName,
      signature: 's',
      body: [text],
    })
  const respond = (path, response, results = new Map()) => {
    const record = state.requests.get(path)
    if (record === undefined || record.responded) return Promise.resolve()
    record.responded = true
    return emit({
      path,
      destination: record.sender,
      interface: REQUEST_INTERFACE,
      member: 'Response',
      signature: 'ua{sv}',
      body: [response, results],
    })
  }
  const handle_path = (message, options, key, prefix) => {
    state.seq += 1
    const chosen = token_of(options, key) ?? `dom${state.seq}`
    return `${prefix}/${sender_key(message.sender)}/${chosen}`
  }
  const close_fds = async (fds) => {
    if (typeof bus.close_fd !== 'function') return
    for (const fd of fds) {
      if (Number.isInteger(fd) && fd >= 0) await attempt(() => bus.close_fd(fd))
    }
  }
  const properties_call = async (message, table) => {
    if (message.member === 'Get') {
      const [interface_name, name] = body_of(message)
      const found = table.get(interface_name)?.get(name)
      if (found === undefined) {
        return reply_error(message, UNKNOWN_PROPERTY, `no property ${interface_name}.${name}`)
      }
      return reply(message, 'v', [found])
    }
    if (message.member === 'GetAll') {
      const [interface_name] = body_of(message)
      return reply(message, 'a{sv}', [new Map(table.get(interface_name) ?? new Map())])
    }
    if (message.member === 'Set') return reply_error(message, READ_ONLY, 'properties are read-only')
    return reply_error(message, UNKNOWN_METHOD, `unknown properties method ${message.member ?? ''}`)
  }
  const introspect_call = (message, xml) => reply(message, 's', [xml])
  const settings_call = async (message) => {
    if (message.member === 'ReadAll') {
      const [namespaces] = body_of(message)
      return reply(message, 'a{sa{sv}}', [settings_snapshot(settings, namespaces)])
    }
    if (message.member === 'Read' || message.member === 'ReadOne') {
      const [namespace, key] = body_of(message)
      const value = setting_value(settings, namespace, key)
      if (value === null) return reply_error(message, NOT_FOUND, 'Requested setting not found')
      return reply(message, 'v', [message.member === 'Read' ? variant('v', value) : value])
    }
    return reply_error(message, UNKNOWN_METHOD, `unknown settings method ${message.member ?? ''}`)
  }
  const status_map = () =>
    new Map([
      ['available', variant('b', network.available)],
      ['metered', variant('b', network.metered)],
      ['connectivity', variant('u', network.connectivity)],
    ])
  const network_call = async (message) => {
    switch (message.member) {
      case 'GetAvailable':
        return reply(message, 'b', [network.available])
      case 'GetMetered':
        return reply(message, 'b', [network.metered])
      case 'GetConnectivity':
        return reply(message, 'u', [network.connectivity])
      case 'GetStatus':
        return reply(message, 'a{sv}', [status_map()])
      case 'CanReach':
        return reply(message, 'b', [true])
      default:
        return reply_error(message, UNKNOWN_METHOD, `unknown network method ${message.member ?? ''}`)
    }
  }
  const inhibit_call = async (message) => {
    if (message.member === 'Inhibit' || message.member === 'CreateMonitor') {
      const options = body_of(message)[message.member === 'Inhibit' ? 2 : 1]
      const request = handle_path(message, options, 'handle_token', REQUEST_PREFIX)
      const session = handle_path(message, options, 'session_handle_token', SESSION_PREFIX)
      state.requests.set(request, { sender: message.sender, responded: false })
      state.sessions.set(session, { sender: message.sender })
      await reply(message, 'o', [request])
      await respond(request, 0, new Map([['session_handle', variant('s', session)]]))
      return null
    }
    if (message.member === 'QueryEndResponse') return reply(message, '', [])
    return reply_error(message, UNKNOWN_METHOD, `unknown inhibit method ${message.member ?? ''}`)
  }
  const run_secret = async (spec) => {
    if (!Number.isInteger(spec.fd) || spec.fd < 0) {
      await respond(spec.request, 2, new Map())
      return
    }
    const outcome = await attempt(() => retrieve_secret(bus, spec))
    const returned = outcome instanceof Error ? [] : outcome.returned_fds
    await close_fds([spec.fd, ...returned])
    if (outcome instanceof Error || outcome.response !== 0) {
      await respond(spec.request, 2, new Map())
      return
    }
    await respond(spec.request, 0, outcome.results)
  }
  const secret_failure = (request) => () => respond(request, 2, new Map())
  const schedule_secret = (spec) => {
    Promise.resolve().then(() => run_secret(spec)).catch(secret_failure(spec.request))
  }
  const secret_call = async (message) => {
    if (message.member !== 'RetrieveSecret') {
      return reply_error(message, UNKNOWN_METHOD, `unknown secret method ${message.member ?? ''}`)
    }
    const [fd_index, options] = body_of(message)
    const request = handle_path(message, options, 'handle_token', REQUEST_PREFIX)
    state.requests.set(request, { sender: message.sender, responded: false })
    const fd = Array.isArray(message.fds) ? message.fds[Number(fd_index)] : undefined
    const app_id = state.apps.get(message.sender) ?? ''
    await reply(message, 'o', [request])
    schedule_secret({ request, app_id, fd, options })
    return null
  }
  const registry_call = async (message) => {
    if (message.member !== 'Register') {
      return reply_error(message, UNKNOWN_METHOD, `unknown registry method ${message.member ?? ''}`)
    }
    const [app_id] = body_of(message)
    if (typeof app_id === 'string' && app_id !== '') state.apps.set(message.sender, app_id)
    return reply(message, '', [])
  }
  const dispatch_root = async (message) => {
    if (message.interface === PROPERTIES_INTERFACE) return properties_call(message, ROOT_PROPERTIES)
    if (message.interface === INTROSPECTABLE_INTERFACE) return introspect_call(message, portal_xml())
    if (message.interface === SETTINGS_INTERFACE) return settings_call(message)
    if (message.interface === NETWORK_INTERFACE) return network_call(message)
    if (message.interface === INHIBIT_INTERFACE) return inhibit_call(message)
    if (message.interface === SECRET_INTERFACE) return secret_call(message)
    if (message.interface === REGISTRY_INTERFACE) return registry_call(message)
    return reply_error(message, UNKNOWN_METHOD, `unknown method ${message.member ?? ''}`)
  }
  const dispatch_object = async (message) => {
    const is_request = message.path.startsWith(`${REQUEST_PREFIX}/`)
    const is_session = message.path.startsWith(`${SESSION_PREFIX}/`)
    if (!is_request && !is_session) {
      return reply_error(message, UNKNOWN_METHOD, `unknown object ${message.path}`)
    }
    if (message.interface === PROPERTIES_INTERFACE) return properties_call(message, OBJECT_PROPERTIES)
    if (message.interface === INTROSPECTABLE_INTERFACE) {
      return introspect_call(message, is_request ? request_xml() : session_xml())
    }
    if (is_request && message.interface === REQUEST_INTERFACE && message.member === 'Close') {
      await reply(message, '', [])
      await respond(message.path, 1, new Map())
      state.requests.delete(message.path)
      return null
    }
    if (is_session && message.interface === SESSION_INTERFACE && message.member === 'Close') {
      const record = state.sessions.get(message.path)
      await reply(message, '', [])
      state.sessions.delete(message.path)
      await emit({
        path: message.path,
        destination: record?.sender ?? null,
        interface: SESSION_INTERFACE,
        member: 'Closed',
        signature: 'o',
        body: [message.path],
      })
      return null
    }
    return reply_error(message, UNKNOWN_METHOD, `unknown method ${message.member ?? ''}`)
  }
  const dispatch = (message) => {
    if (!state.owned) return null
    if (message.path === PORTAL_PATH) return dispatch_root(message)
    return dispatch_object(message)
  }
  const call_failure = (info) => (error) => reply_error(info, FAILED, error?.message ?? String(error))
  const on_call = (info) => {
    Promise.resolve().then(() => dispatch(info)).catch(call_failure(info))
    return null
  }
  const start = async () => {
    if (state.started !== null) return state.started
    const result = await attempt(() => bus.request_name(PORTAL_NAME, 0))
    const code = result instanceof Error ? 3 : Number(result?.code)
    if (code === 1 || code === 4) {
      state.owned = true
      const unsubscribe = await attempt(() =>
        bus.on({ type: 'method_call', path_namespace: PORTAL_PATH }, on_call)
      )
      state.unsubscribe = typeof unsubscribe === 'function' ? unsubscribe : null
    }
    state.started = Object.freeze({ code: Number.isFinite(code) ? code : 3 })
    return state.started
  }
  const stop = async () => {
    if (typeof state.unsubscribe === 'function') state.unsubscribe()
    state.unsubscribe = null
    if (state.owned && typeof bus.release_name === 'function') {
      await attempt(() => bus.release_name(PORTAL_NAME))
    }
    state.owned = false
    state.requests.clear()
    state.sessions.clear()
    state.apps.clear()
  }
  return Object.freeze({
    start,
    stop,
    get owned() {
      return state.owned
    },
  })
}
