import { env } from 'rt:io'
import { authenticate } from './auth.js'
import { parse_address } from './address.js'
import { build_message, message_length, parse_message } from './message.js'
import { concat_bytes, open_socket, sleep_ms } from './socket.js'

const BUS_DESTINATION = 'org.freedesktop.DBus'
const BUS_PATH = '/org/freedesktop/DBus'
const BUS_INTERFACE = 'org.freedesktop.DBus'
const PROPERTIES_INTERFACE = 'org.freedesktop.DBus.Properties'
const DEFAULT_TIMEOUT_MS = 5000
const AUTH_TIMEOUT_MS = 5000
const POLL_PAUSE_MS = 1
const CLOSED = 'dbus: the connection is closed'
const NO_REPLY = 'org.freedesktop.DBus.Error.NoReply'
const MATCH_KEYS = ['type', 'sender', 'interface', 'member', 'path', 'path_namespace']

const the_error = (error) => error
const the_noop = () => {}

const deferred = () => {
  const { promise, resolve, reject } = Promise.withResolvers()
  promise.catch(the_noop)
  return { promise, resolve, reject, settled: false }
}

const settle = (entry, value) => {
  if (entry.settled) return
  entry.settled = true
  entry.resolve(value)
}

const no_reply_error = (member, timeout) => {
  const error = new Error(`dbus: no reply to ${member ?? 'method call'} within ${timeout}ms`)
  error.name = NO_REPLY
  return error
}

const reply_error = (message) => {
  const name = message.fields.errorName ?? 'org.freedesktop.DBus.Error.Failed'
  const detail = typeof message.body[0] === 'string' ? message.body[0] : name
  const error = new Error(`${name}: ${detail}`)
  error.name = name
  error.dbusName = name
  error.body = message.body
  return error
}

const message_info = (message) => ({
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
})

const in_namespace = (path, namespace) => {
  if (typeof path !== 'string') return false
  const base = namespace.endsWith('/') ? namespace.slice(0, -1) : namespace
  return path === base || path.startsWith(`${base}/`)
}

const sender_matches = (expected, actual) => {
  if (expected === undefined) return true
  if (typeof expected === 'string' && !expected.startsWith(':')) return true
  return expected === actual
}

const matches = (rule, message) => {
  if (rule.type !== undefined && rule.type !== message.type) return false
  if (!sender_matches(rule.sender, message.fields.sender)) return false
  if (rule.interface !== undefined && rule.interface !== message.fields.interface) return false
  if (rule.member !== undefined && rule.member !== message.fields.member) return false
  if (rule.path !== undefined && rule.path !== message.fields.path) return false
  if (rule.path_namespace !== undefined && !in_namespace(message.fields.path, rule.path_namespace)) return false
  return true
}

const MATCH_TOKEN = /([A-Za-z_]+)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|([^,]+))/g

const unescape_match = (text) => text.replace(/\\(['\\])/g, '$1')

const parse_match = (text) => {
  const rule = {}
  MATCH_TOKEN.lastIndex = 0
  let match
  while ((match = MATCH_TOKEN.exec(text)) !== null) rule[match[1]] = unescape_match(match[2] ?? match[3] ?? '')
  return rule
}

const normalize_rule = (rule) => (typeof rule === 'string' ? parse_match(rule) : { type: 'signal', ...rule })

const quote_match = (value) => `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`

const match_string = (rule) =>
  MATCH_KEYS.filter((key) => rule[key] !== undefined).map((key) => `${key}=${quote_match(rule[key])}`).join(',')

const deliver = (handler, info) => {
  try {
    const result = handler(info)
    if (result && typeof result.catch === 'function') result.catch(the_noop)
  } catch (error) {
    the_noop()
  }
}

const variant_of = (options) => {
  if (options.signature !== undefined && options.signature !== null) return { signature: options.signature, value: options.value }
  const value = options.value
  if (value && typeof value === 'object' && typeof value.signature === 'string' && 'value' in value) return value
  return null
}

export const connect = async (options = {}) => {
  const { transport = null, address = null, uid = undefined } = options
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS
  const link = transport === null ? await open_link(address, uid, options.auth_timeout) : transport
  if (link instanceof Error) return link
  const bus = create_bus(link, timeout)
  const hello = await bus.call({
    destination: BUS_DESTINATION,
    path: BUS_PATH,
    interface: BUS_INTERFACE,
    member: 'Hello',
  })
  if (hello instanceof Error) {
    await bus.close()
    return hello
  }
  bus.unique_name = hello[0]
  return bus
}

const open_link = async (address, uid, auth_timeout) => {
  const target = address ?? env('DBUS_SESSION_BUS_ADDRESS')
  const endpoint = parse_address(target)
  if (endpoint instanceof Error) return endpoint
  const link = await open_socket(endpoint)
  if (link instanceof Error) return link
  const authenticated = await authenticate(link, { uid, timeout: auth_timeout ?? AUTH_TIMEOUT_MS })
  if (authenticated instanceof Error) {
    await link.close()
    return authenticated
  }
  return link
}

const create_bus = (transport, default_timeout) => {
  let serial = 0
  let unique_name = null
  let closed = false
  let buffer = new Uint8Array(0)
  const pending = new Map()
  const rules = []

  const next_serial = () => {
    serial = serial >= 0xffffffff ? 1 : serial + 1
    return serial
  }

  const shutdown = () => {
    if (closed) return
    closed = true
    const error = new Error(CLOSED)
    for (const entry of pending.values()) {
      entry.settled = true
      entry.reject(error)
    }
    pending.clear()
    rules.length = 0
  }

  const send_fields = async (fields) => {
    if (closed) return new Error(CLOSED)
    const value = fields.serial === undefined ? next_serial() : fields.serial
    const bytes = build_message({ ...fields, serial: value })
    const sent = await transport.send(bytes).catch(the_error)
    return sent instanceof Error ? sent : value
  }

  const settle_reply = (message) => {
    const entry = pending.get(message.fields.replySerial)
    if (entry === undefined) return 0
    pending.delete(message.fields.replySerial)
    settle(entry, message.type === 'error' ? reply_error(message) : message.body)
    return 1
  }

  const dispatch = (message) => {
    if (message.type === 'method_return' || message.type === 'error') return settle_reply(message)
    const info = message_info(message)
    let delivered = 0
    for (const record of rules) {
      if (!matches(record.rule, message)) continue
      deliver(record.handler, info)
      delivered += 1
    }
    return 1
  }

  const drain = () => {
    let count = 0
    for (;;) {
      const total = message_length(buffer)
      if (total === null) break
      const bytes = buffer.subarray(0, total)
      buffer = buffer.subarray(total)
      const message = parse_message(bytes)
      if (message instanceof Error) continue
      count += dispatch(message)
    }
    return count
  }

  const pump = async (options = {}) => {
    const timeout = options.timeout ?? 0
    const until = options.until ?? null
    const deadline = Date.now() + Math.max(0, timeout)
    let count = 0
    for (;;) {
      if (closed) return count
      if (until !== null && until()) return count
      if (transport.closed === true) {
        shutdown()
        return count
      }
      await transport.pump_readable().catch(the_noop)
      const fresh = transport.take()
      if (fresh.length > 0) {
        buffer = concat_bytes([buffer, fresh])
        count += drain()
        continue
      }
      if (Date.now() >= deadline) return count
      await sleep_ms(POLL_PAUSE_MS)
    }
  }

  const call = async (request = {}) => {
    if (closed) return new Error(CLOSED)
    const target = next_serial()
    const entry = deferred()
    pending.set(target, entry)
    const sent = await send_fields({ ...request, type: 'method_call', serial: target })
    if (sent instanceof Error) {
      pending.delete(target)
      return sent
    }
    const timeout = request.timeout ?? default_timeout
    const deadline = Date.now() + timeout
    while (!entry.settled && !closed && transport.closed !== true && Date.now() < deadline) {
      await pump({ timeout: Math.max(0, deadline - Date.now()), until: () => entry.settled })
    }
    if (!entry.settled) {
      pending.delete(target)
      settle(entry, no_reply_error(request.member, timeout))
    }
    return entry.promise
  }

  const send = (fields = {}) => send_fields({ type: 'method_call', ...fields })

  const emit = (fields = {}) => send_fields({ type: 'signal', ...fields })

  const match_member = (text, member) =>
    send_fields({
      type: 'method_call',
      destination: BUS_DESTINATION,
      path: BUS_PATH,
      interface: BUS_INTERFACE,
      member,
      signature: 's',
      body: [text],
    })

  const on = (rule, handler) => {
    if (typeof handler !== 'function') throw new Error('dbus: on() needs a handler function')
    const normalized = normalize_rule(rule)
    const text = typeof rule === 'string' ? rule : match_string(normalized)
    const record = { rule: normalized, handler }
    rules.push(record)
    if (text !== '') match_member(text, 'AddMatch').catch(the_noop)
    let active = true
    return () => {
      if (!active) return
      active = false
      const index = rules.indexOf(record)
      if (index >= 0) rules.splice(index, 1)
      if (text !== '') match_member(text, 'RemoveMatch').catch(the_noop)
    }
  }

  const request_name = async (name, flags = 0) => {
    const reply = await call({
      destination: BUS_DESTINATION,
      path: BUS_PATH,
      interface: BUS_INTERFACE,
      member: 'RequestName',
      signature: 'su',
      body: [name, flags],
    })
    return reply instanceof Error ? reply : { code: reply[0] }
  }

  const release_name = async (name) => {
    const reply = await call({
      destination: BUS_DESTINATION,
      path: BUS_PATH,
      interface: BUS_INTERFACE,
      member: 'ReleaseName',
      signature: 's',
      body: [name],
    })
    return reply instanceof Error ? reply : { code: reply[0] }
  }

  const properties_call = (options, member, signature, body) =>
    call({
      destination: options.destination,
      path: options.path,
      interface: PROPERTIES_INTERFACE,
      member,
      signature,
      body,
      timeout: options.timeout,
    })

  const get_property = async (options) => {
    const reply = await properties_call(options, 'Get', 'ss', [options.interface, options.name])
    if (reply instanceof Error) return reply
    const variant = reply[0]
    return variant && typeof variant === 'object' ? variant.value : variant
  }

  const set_property = async (options) => {
    const variant = variant_of(options)
    if (variant === null) return new Error('dbus: set_property needs a signature')
    const reply = await properties_call(options, 'Set', 'ssv', [options.interface, options.name, variant])
    return reply instanceof Error ? reply : undefined
  }

  const get_all_properties = async (options) => {
    const reply = await properties_call(options, 'GetAll', 's', [options.interface])
    if (reply instanceof Error) return reply
    const properties = reply[0]
    if (!(properties instanceof Map)) return properties
    return new Map([...properties].map(([name, variant]) => [name, variant?.value ?? variant]))
  }

  const close = async () => {
    if (closed) return
    shutdown()
    await transport.close().catch(the_noop)
  }

  return {
    get unique_name() {
      return unique_name
    },
    set unique_name(value) {
      unique_name = value
    },
    get connected() {
      return !closed && transport.closed !== true
    },
    call,
    send,
    emit,
    on,
    pump,
    request_name,
    release_name,
    get_property,
    set_property,
    get_all_properties,
    close,
  }
}
