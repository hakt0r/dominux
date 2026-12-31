import { env } from 'rt:io'
import { attempt, noop, the_error } from '../async.js'
import { authenticate } from './auth.js'
import { parse_address } from './address.js'
import { build_message, message_length, parse_message } from './message.js'
import { concat_bytes, open_socket, sleep_ms } from './socket.js'
export const BUS_DESTINATION = 'org.freedesktop.DBus'
export const BUS_PATH = '/org/freedesktop/DBus'
export const BUS_INTERFACE = 'org.freedesktop.DBus'
export const PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties'
export const DEFAULT_TIMEOUT_MS = 5000
export const AUTH_TIMEOUT_MS = 5000
export const CLOSED = 'dbus: the connection is closed'
export const NO_REPLY = 'org.freedesktop.DBus.Error.NoReply'
export const BUS_FIELDS = Object.freeze({
  destination: BUS_DESTINATION,
  path: BUS_PATH,
  interface: BUS_INTERFACE,
})
const MATCH_KEYS = ['type', 'sender', 'interface', 'member', 'path', 'path_namespace']
const MATCH_TOKEN = /([A-Za-z_]+)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|([^,]+))/g
export const deferred = () => {
  const { promise, resolve, reject } = Promise.withResolvers()
  promise.catch(noop)
  return { promise, resolve, reject, settled: false }
}
export const settle = (entry, value) => {
  if (entry.settled) return
  entry.settled = true
  entry.resolve(value)
}
export const no_reply_error = (member, timeout) => {
  const error = new Error(`dbus: no reply to ${member ?? 'method call'} within ${timeout}ms`)
  error.name = NO_REPLY
  return error
}
export const reply_error = (message) => {
  const name = message.fields.errorName ?? 'org.freedesktop.DBus.Error.Failed'
  const detail = typeof message.body[0] === 'string' ? message.body[0] : name
  return Object.assign(new Error(`${name}: ${detail}`), { name, dbusName: name, body: message.body })
}
export const message_info = (message) => ({
  type: message.type,
  sender: message.fields.sender ?? null,
  path: message.fields.path ?? null,
  interface: message.fields.interface ?? null,
  member: message.fields.member ?? null,
  signature: message.signature,
  body: message.body,
  serial: message.serial,
  destination: message.fields.destination ?? null,
  errorName: message.fields.errorName ?? null,
  replySerial: message.fields.replySerial ?? null,
  unixFds: message.fields.unixFds ?? 0,
  fds: Array.isArray(message.fds) ? message.fds : [],
})
const in_namespace = (path, namespace) => {
  if (typeof path !== 'string') return false
  const base = namespace.endsWith('/') ? namespace.slice(0, -1) : namespace
  return path === base || path.startsWith(`${base}/`)
}
export const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (
    rule.sender !== undefined && typeof rule.sender === 'string' && rule.sender.startsWith(':') &&
    rule.sender !== message.fields.sender
  ) return false
  if (rule.interface !== undefined && rule.interface !== message.fields.interface) return false
  if (rule.member !== undefined && rule.member !== message.fields.member) return false
  if (rule.path !== undefined && rule.path !== message.fields.path) return false
  if (rule.path_namespace !== undefined && !in_namespace(message.fields.path, rule.path_namespace)) return false
  return true
}
const parse_match = (text) => {
  const rule = {}
  MATCH_TOKEN.lastIndex = 0
  for (let match = MATCH_TOKEN.exec(text); match !== null; match = MATCH_TOKEN.exec(text)) {
    rule[match[1]] = (match[2] ?? match[3] ?? '').replace(/\\(['\\])/g, '$1')
  }
  return rule
}
export const normalize_rule = (rule) => (typeof rule === 'string' ? parse_match(rule) : { type: 'signal', ...rule })
const quote_match = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
export const match_string = (rule) =>
  MATCH_KEYS.filter((key) => rule[key] !== undefined).map((key) => `${key}=${quote_match(rule[key])}`).join(',')
export const deliver = (handler, info) => {
  try {
    const result = handler(info)
    if (result && typeof result.catch === 'function') result.catch(noop)
  } catch {}
}
export const variant_of = (options) => {
  if (options.signature !== undefined && options.signature !== null) {
    return { signature: options.signature, value: options.value }
  }
  const value = options.value
  return value && typeof value === 'object' && typeof value.signature === 'string' && 'value' in value ? value : null
}
export const resolve_link = async (value) => {
  const made = await Promise.resolve().then(() => (typeof value === 'function' ? value() : value)).catch(the_error)
  if (made instanceof Error) return made
  return made === null || made === undefined ? new Error('dbus: the transport factory returned no transport') : made
}
export const open_link = async (address, uid, auth_timeout, want_fds, socket_adapter = null) => {
  const endpoint = parse_address(address ?? env('DBUS_SESSION_BUS_ADDRESS'))
  if (endpoint instanceof Error) return endpoint
  const settings = { fds: want_fds === true }
  if (socket_adapter !== null && socket_adapter !== undefined) settings.unix = socket_adapter
  const link = await open_socket(endpoint, settings)
  if (link instanceof Error) return link
  const authenticated = await authenticate(link, {
    uid,
    timeout: auth_timeout ?? AUTH_TIMEOUT_MS,
    unix_fd: want_fds === true,
  })
  if (!(authenticated instanceof Error)) return link
  await link.close()
  return authenticated
}
export const open_factory_of = (options, want_fds) => {
  const { transport = null, address = null, uid = undefined } = options
  if (typeof options.open === 'function') return () => resolve_link(options.open)
  if (typeof options.connect_transport === 'function') return () => resolve_link(options.connect_transport)
  if (typeof transport === 'function') return () => resolve_link(transport)
  if (transport !== null && transport !== undefined) return null
  return () => open_link(address, uid, options.auth_timeout, want_fds, options.unix ?? null)
}
const parse_hello = (buffer) => {
  let rest = buffer
  for (;;) {
    const total = message_length(rest)
    if (total === null) return { result: null, rest }
    const message = parse_message(rest.subarray(0, total))
    rest = rest.subarray(total)
    if (message instanceof Error || message.fields.replySerial !== 1) continue
    if (message.type === 'error') return { result: reply_error(message), rest }
    if (message.type === 'method_return') {
      const result = typeof message.body[0] === 'string'
        ? message.body[0]
        : new Error('dbus: Hello returned no unique name')
      return { result, rest }
    }
  }
}
const wake_link = (link, timeout) => {
  if (typeof link.wait_readable === 'function') {
    return Promise.resolve().then(() => link.wait_readable(timeout)).catch(the_error)
  }
  return Promise.resolve().then(() => link.pump_readable()).catch(noop)
}
export const hello_over = async (link, timeout) => {
  const request = build_message({ type: 'method_call', serial: 1, ...BUS_FIELDS, member: 'Hello' })
  const sent = await Promise.resolve().then(() => link.send(request)).catch(the_error)
  if (sent instanceof Error) return sent
  const deadline = Date.now() + timeout
  let buffer = new Uint8Array(0)
  for (;;) {
    const fresh = link.take()
    if (fresh !== undefined && fresh !== null && fresh.length > 0) {
      buffer = concat_bytes([buffer, fresh])
    }
    const parsed = parse_hello(buffer)
    buffer = parsed.rest
    if (parsed.result !== null) {
      if (buffer.length > 0 && typeof link.unread === 'function') link.unread(buffer)
      return parsed.result
    }
    if (link.closed === true) return new Error(CLOSED)
    const left = deadline - Date.now()
    if (left <= 0) return no_reply_error('Hello', timeout)
    const waited = await wake_link(link, left)
    if (waited instanceof Error) return waited
  }
}
export const clock_of = (setup) => {
  const clock = setup.clock ?? null
  return {
    now: setup.now ?? (typeof clock?.now === 'function' ? () => clock.now() : () => Date.now()),
    setTimeout: (fn, ms) => (typeof clock?.setTimeout === 'function' ? clock.setTimeout(fn, ms) : setTimeout(fn, ms)),
    clearTimeout: (id) => (typeof clock?.clearTimeout === 'function' ? clock.clearTimeout(id) : clearTimeout(id)),
    sleep: setup.sleep ?? sleep_ms,
  }
}
export const create_rule_handler = (rules, send_fields) => {
  const match_member = (text, member) =>
    send_fields({ type: 'method_call', ...BUS_FIELDS, member, signature: 's', body: [text] })
  return (rule, handler) => {
    if (typeof handler !== 'function') throw new Error('dbus: on() needs a handler function')
    const normalized = normalize_rule(rule)
    const text = typeof rule === 'string' ? rule : match_string(normalized)
    const record = { rule: normalized, handler, text }
    rules.push(record)
    if (text !== '') match_member(text, 'AddMatch').catch(noop)
    let active = true
    return () => {
      if (!active) return
      active = false
      const index = rules.indexOf(record)
      if (index >= 0) rules.splice(index, 1)
      if (text !== '') match_member(text, 'RemoveMatch').catch(noop)
    }
  }
}
export const restore_subscriptions = async (write_on, target, rules, names) => {
  for (const record of rules) {
    if (record.text === '') continue
    const sent = await write_on(target, {
      type: 'method_call',
      ...BUS_FIELDS,
      member: 'AddMatch',
      signature: 's',
      body: [record.text],
    })
    if (sent instanceof Error) return sent
  }
  for (const [name, flags] of names) {
    const sent = await write_on(target, {
      type: 'method_call',
      ...BUS_FIELDS,
      member: 'RequestName',
      signature: 'su',
      body: [name, flags],
    })
    if (sent instanceof Error) return sent
  }
  return true
}
