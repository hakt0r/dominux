import { env } from 'rt:io'
import { authenticate } from './auth.js'
import { parse_address } from './address.js'
import { build_message, message_length, parse_message } from './message.js'
import { reconnect_delay, reconnect_exhausted, reconnect_options } from './reconnect.js'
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
  unixFds: message.fields.unixFds ?? 0,
  fds: Array.isArray(message.fds) ? message.fds : [],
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

const resolve_link = async (value) => {
  const made = await Promise.resolve().then(() => (typeof value === 'function' ? value() : value)).catch(the_error)
  if (made instanceof Error) return made
  if (made === null || made === undefined) return new Error('dbus: the transport factory returned no transport')
  return made
}

const open_initial = async (options, want_fds) => {
  const { transport = null, address = null, uid = undefined } = options
  if (transport !== null && transport !== undefined) return resolve_link(transport)
  return open_link(address, uid, options.auth_timeout, want_fds)
}

const open_factory_of = (options, want_fds) => {
  const { transport = null, address = null, uid = undefined } = options
  if (typeof options.open === 'function') return () => resolve_link(options.open)
  if (typeof options.connect_transport === 'function') return () => resolve_link(options.connect_transport)
  if (typeof transport === 'function') return () => resolve_link(transport)
  if (transport === null || transport === undefined) {
    return () => open_link(address, uid, options.auth_timeout, want_fds)
  }
  return null
}

const hello_over = async (link, timeout) => {
  const request = build_message({
    type: 'method_call',
    serial: 1,
    destination: BUS_DESTINATION,
    path: BUS_PATH,
    interface: BUS_INTERFACE,
    member: 'Hello',
  })
  const sent = await Promise.resolve().then(() => link.send(request)).catch(the_error)
  if (sent instanceof Error) return sent
  const deadline = Date.now() + timeout
  let buffer = new Uint8Array(0)
  for (;;) {
    if (link.closed === true) return new Error(CLOSED)
    await Promise.resolve().then(() => link.pump_readable()).catch(the_noop)
    const fresh = link.take()
    if (fresh !== undefined && fresh !== null && fresh.length > 0) {
      buffer = concat_bytes([buffer, fresh])
      for (;;) {
        const total = message_length(buffer)
        if (total === null) break
        const bytes = buffer.subarray(0, total)
        buffer = buffer.subarray(total)
        const message = parse_message(bytes)
        if (message instanceof Error) continue
        if (message.fields.replySerial !== 1) continue
        if (message.type === 'error') return reply_error(message)
        if (message.type === 'method_return') {
          return typeof message.body[0] === 'string' ? message.body[0] : new Error('dbus: Hello returned no unique name')
        }
      }
    }
    if (Date.now() >= deadline) return no_reply_error('Hello', timeout)
    await sleep_ms(POLL_PAUSE_MS)
  }
}

export const connect = async (options = {}) => {
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS
  const want_fds = options.unix_fd === true || options.fds === true
  const factory = open_factory_of(options, want_fds)
  const explicit = options.reconnect ?? options.auto_reconnect
  const policy = explicit === false
    ? null
    : (reconnect_options(options) ?? (factory !== null ? reconnect_options({ reconnect: true }) : null))
  const link = await open_initial(options, want_fds)
  if (link instanceof Error) return link
  const unique_name = await hello_over(link, timeout)
  if (unique_name instanceof Error) {
    await Promise.resolve().then(() => link.close()).catch(the_noop)
    return unique_name
  }
  return create_bus(link, timeout, want_fds, {
    unique_name,
    policy,
    factory,
    on_reconnect: options.on_reconnect,
    clock: options.clock,
    now: options.now,
    sleep: options.sleep,
  })
}

const open_link = async (address, uid, auth_timeout, want_fds) => {
  const target = address ?? env('DBUS_SESSION_BUS_ADDRESS')
  const endpoint = parse_address(target)
  if (endpoint instanceof Error) return endpoint
  const link = await open_socket(endpoint, { fds: want_fds === true })
  if (link instanceof Error) return link
  const authenticated = await authenticate(link, {
    uid,
    timeout: auth_timeout ?? AUTH_TIMEOUT_MS,
    unix_fd: want_fds === true,
  })
  if (authenticated instanceof Error) {
    await link.close()
    return authenticated
  }
  return link
}

const clock_of = (setup) => {
  const clock = setup.clock ?? null
  return {
    now: setup.now ?? (typeof clock?.now === 'function' ? () => clock.now() : () => Date.now()),
    setTimeout: (fn, ms) => (typeof clock?.setTimeout === 'function' ? clock.setTimeout(fn, ms) : setTimeout(fn, ms)),
    clearTimeout: (id) => (typeof clock?.clearTimeout === 'function' ? clock.clearTimeout(id) : clearTimeout(id)),
    sleep: setup.sleep ?? sleep_ms,
  }
}

const create_bus = (initial_link, default_timeout, fds_enabled = false, setup = {}) => {
  const time = clock_of(setup)
  const policy = setup.policy ?? null
  const open_factory = setup.factory ?? null
  const on_reconnect = setup.on_reconnect ?? null
  let serial = 1
  let unique_name = setup.unique_name ?? null
  let closed = false
  let link = initial_link
  let buffer = new Uint8Array(0)
  let fd_pool = []
  let reconnect_attempts = 0
  let reconnect_count = 0
  let reconnect_at = null
  let reconnect_timer = null
  let reconnect_promise = null
  let last_reconnect_error = null
  const pending = new Map()
  const rules = []
  const names = new Map()

  const alive = () => !closed && link !== null && link.closed !== true

  const close_received = (fds, target = link ?? initial_link) => {
    if (!Array.isArray(fds) || fds.length === 0) return
    if (typeof target?.close_fd !== 'function') return
    for (const fd of fds) Promise.resolve().then(() => target.close_fd(fd)).catch(the_noop)
  }

  const next_serial = () => {
    serial = serial >= 0xffffffff ? 1 : serial + 1
    return serial
  }

  const reject_pending = (error) => {
    for (const entry of pending.values()) {
      entry.settled = true
      entry.reject(error)
    }
    pending.clear()
  }

  const clear_reconnect_timer = () => {
    if (reconnect_timer === null) return
    time.clearTimeout(reconnect_timer)
    reconnect_timer = null
  }

  const shutdown = () => {
    if (closed) return
    closed = true
    clear_reconnect_timer()
    reconnect_at = null
    reject_pending(new Error(CLOSED))
    rules.length = 0
    names.clear()
    close_received(fd_pool)
    fd_pool = []
  }

  const arm_reconnect = () => {
    if (closed || policy === null || open_factory === null || reconnect_timer !== null) return
    if (reconnect_exhausted(policy, reconnect_attempts + 1)) return
    const delay = Math.max(0, (reconnect_at ?? time.now()) - time.now())
    reconnect_timer = time.setTimeout(() => {
      reconnect_timer = null
      reconnect_at = null
      attempt_reconnect().catch(the_noop)
    }, delay)
  }

  const schedule_reconnect = () => {
    if (closed || policy === null || open_factory === null || reconnect_promise !== null) return
    if (reconnect_exhausted(policy, reconnect_attempts + 1)) return
    reconnect_at = time.now() + reconnect_delay(policy, reconnect_attempts + 1)
    arm_reconnect()
  }

  const drop_link = () => {
    if (link === null) return
    const dead = link
    link = null
    buffer = new Uint8Array(0)
    close_received(fd_pool, dead)
    fd_pool = []
    reject_pending(new Error(CLOSED))
    if (typeof dead.close === 'function') Promise.resolve().then(() => dead.close()).catch(the_noop)
    schedule_reconnect()
  }

  const write_on = async (target, fields, fds_override = null) => {
    if (target === null || target === undefined || target.closed === true) return new Error(CLOSED)
    const { fds: field_fds = [], ...rest } = fields
    const fds = Array.isArray(fds_override) ? fds_override : (Array.isArray(field_fds) ? field_fds : [])
    const value = rest.serial === undefined ? next_serial() : rest.serial
    const message = { ...rest, serial: value }
    if (fds.length > 0 && message.unixFds === undefined) message.unixFds = fds.length
    const bytes = build_message(message)
    const sent = fds.length > 0
      ? await target.send(bytes, fds).catch(the_error)
      : await target.send(bytes).catch(the_error)
    return sent instanceof Error ? sent : value
  }

  const send_fields = async (fields, fds_override = null) => {
    if (closed) return new Error(CLOSED)
    if (!alive()) {
      if (link !== null && link.closed === true) drop_link()
      return new Error(CLOSED)
    }
    return write_on(link, fields, fds_override)
  }

  const restore = async (target) => {
    for (const record of rules) {
      if (record.text === '') continue
      const sent = await write_on(target, {
        type: 'method_call',
        destination: BUS_DESTINATION,
        path: BUS_PATH,
        interface: BUS_INTERFACE,
        member: 'AddMatch',
        signature: 's',
        body: [record.text],
      })
      if (sent instanceof Error) return sent
    }
    for (const [name, flags] of names) {
      const sent = await write_on(target, {
        type: 'method_call',
        destination: BUS_DESTINATION,
        path: BUS_PATH,
        interface: BUS_INTERFACE,
        member: 'RequestName',
        signature: 'su',
        body: [name, flags],
      })
      if (sent instanceof Error) return sent
    }
    return true
  }

  const fail_reconnect = (error) => {
    reconnect_attempts += 1
    last_reconnect_error = error instanceof Error ? error : new Error(String(error ?? CLOSED))
    if (closed || policy === null || open_factory === null) return last_reconnect_error
    if (reconnect_exhausted(policy, reconnect_attempts)) return last_reconnect_error
    reconnect_at = time.now() + reconnect_delay(policy, reconnect_attempts)
    arm_reconnect()
    return last_reconnect_error
  }

  const attempt_reconnect = (given = null) => {
    if (closed) return Promise.resolve(new Error(CLOSED))
    if (alive()) return Promise.resolve(true)
    if (reconnect_promise !== null) return reconnect_promise
    clear_reconnect_timer()
    reconnect_at = null
    reconnect_promise = (async () => {
      let opened = null
      if (given !== null && given !== undefined) opened = await resolve_link(given)
      else if (typeof open_factory === 'function') opened = await open_factory()
      else return new Error('dbus: no transport is available to reconnect')
      if (opened instanceof Error) return fail_reconnect(opened)
      if (closed) {
        await Promise.resolve().then(() => opened.close()).catch(the_noop)
        return new Error(CLOSED)
      }
      const name = await hello_over(opened, default_timeout)
      if (name instanceof Error) {
        await Promise.resolve().then(() => opened.close()).catch(the_noop)
        return fail_reconnect(name)
      }
      link = opened
      unique_name = name
      buffer = new Uint8Array(0)
      fd_pool = []
      reconnect_attempts = 0
      reconnect_count += 1
      last_reconnect_error = null
      const restored = await restore(opened)
      if (restored instanceof Error) {
        drop_link()
        return restored
      }
      if (typeof on_reconnect === 'function') {
        Promise.resolve()
          .then(() => on_reconnect({ bus: api, unique_name: unique_name, count: reconnect_count }))
          .catch(the_noop)
      }
      return true
    })().finally(() => {
      reconnect_promise = null
    })
    return reconnect_promise
  }

  const wait_for_link = async (deadline) => {
    if (closed) return new Error(CLOSED)
    if (alive()) return link
    if (policy === null) return new Error(CLOSED)
    for (;;) {
      if (closed) return new Error(CLOSED)
      if (alive()) return link
      if (reconnect_promise === null && reconnect_exhausted(policy, reconnect_attempts + 1)) {
        return last_reconnect_error ?? new Error(CLOSED)
      }
      if (reconnect_promise !== null) await reconnect_promise.catch(the_error)
      else if (reconnect_at === null || time.now() >= reconnect_at) await attempt_reconnect().catch(the_error)
      if (alive()) return link
      if (Date.now() >= deadline) return last_reconnect_error ?? new Error(CLOSED)
      const left = deadline - Date.now()
      const wait = reconnect_at === null ? Math.min(left, 10) : Math.min(left, Math.max(1, reconnect_at - time.now()))
      await time.sleep(Math.max(1, wait))
    }
  }

  const settle_reply = (message) => {
    const entry = pending.get(message.fields.replySerial)
    if (entry === undefined) return 0
    pending.delete(message.fields.replySerial)
    if (message.type === 'error') {
      close_received(message.fds)
      settle(entry, reply_error(message))
      return 1
    }
    settle(entry, { body: message.body, fds: Array.isArray(message.fds) ? message.fds : [] })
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
    if (delivered === 0) close_received(info.fds)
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
      const expected = Number.isInteger(message.fields.unixFds) ? message.fields.unixFds : 0
      message.fds = expected > 0 ? fd_pool.splice(0, expected) : []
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
      if (!alive()) {
        if (link !== null && link.closed === true) drop_link()
        if (policy === null || open_factory === null) return count
        if (reconnect_promise === null && (reconnect_at === null || time.now() >= reconnect_at)) {
          await attempt_reconnect().catch(the_error)
          if (alive()) continue
        }
        if (Date.now() >= deadline) return count
        const left = deadline - Date.now()
        const wait = reconnect_at === null ? Math.min(left, 10) : Math.min(left, Math.max(1, reconnect_at - time.now()))
        await time.sleep(Math.max(1, wait))
        continue
      }
      const current = link
      await Promise.resolve().then(() => current.pump_readable()).catch(the_noop)
      if (link !== current) continue
      if (current.closed === true) {
        drop_link()
        continue
      }
      const fresh = current.take()
      const received = typeof current.take_fds === 'function' ? current.take_fds() : []
      if (Array.isArray(received) && received.length > 0) fd_pool.push(...received)
      if (fresh !== undefined && fresh !== null && fresh.length > 0) {
        buffer = concat_bytes([buffer, fresh])
        count += drain()
        continue
      }
      if (Date.now() >= deadline) return count
      await time.sleep(POLL_PAUSE_MS)
    }
  }

  const call_result = async (request = {}) => {
    if (closed) return new Error(CLOSED)
    const timeout = request.timeout ?? default_timeout
    const deadline = Date.now() + timeout
    if (!alive()) {
      if (link !== null && link.closed === true) drop_link()
      const ready = await wait_for_link(deadline)
      if (ready instanceof Error) return ready
    }
    const target = next_serial()
    const entry = deferred()
    pending.set(target, entry)
    const sent = await send_fields({ ...request, type: 'method_call', serial: target })
    if (sent instanceof Error) {
      pending.delete(target)
      return sent
    }
    while (!entry.settled && !closed && Date.now() < deadline) {
      if (!alive()) {
        if (link !== null && link.closed === true) drop_link()
        const ready = await wait_for_link(deadline)
        if (ready instanceof Error) {
          if (!entry.settled) {
            pending.delete(target)
            settle(entry, ready)
          }
          break
        }
      }
      await pump({ timeout: Math.max(0, deadline - Date.now()), until: () => entry.settled })
    }
    if (!entry.settled) {
      pending.delete(target)
      settle(entry, no_reply_error(request.member, timeout))
    }
    return entry.promise
  }

  const call = async (request = {}) => {
    const result = await call_result(request)
    if (result instanceof Error) return result
    close_received(result.fds)
    return result.body
  }

  const call_with_fds = async (request = {}) => {
    const result = await call_result(request)
    if (result instanceof Error) return result
    return { body: result.body, fds: result.fds }
  }

  const send = (fields = {}) => send_fields({ type: 'method_call', ...fields })

  const emit = (fields = {}) => send_fields({ type: 'signal', ...fields })

  const send_with_fds = (fields = {}, fds = []) => send_fields({ type: 'method_call', ...fields }, fds)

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
    const record = { rule: normalized, handler, text }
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
    if (reply instanceof Error) return reply
    if (reply[0] === 1 || reply[0] === 2 || reply[0] === 4) names.set(name, flags)
    return { code: reply[0] }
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
    if (reply instanceof Error) return reply
    names.delete(name)
    return { code: reply[0] }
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

  const reconnect = async (override = null) => {
    if (closed) return new Error(CLOSED)
    if (alive()) return true
    const given = override !== null && typeof override === 'object' && Object.hasOwn(override, 'transport')
      ? override.transport
      : override
    return attempt_reconnect(given ?? null)
  }

  const close = async () => {
    if (closed) return
    const target = link
    shutdown()
    link = null
    if (target !== null && target !== undefined && typeof target.close === 'function') {
      await Promise.resolve().then(() => target.close()).catch(the_noop)
    }
  }

  const api = {
    get unique_name() {
      return unique_name
    },
    set unique_name(value) {
      unique_name = value
    },
    get connected() {
      return alive()
    },
    get reconnecting() {
      return !closed && link === null && policy !== null && (reconnect_promise !== null || reconnect_timer !== null)
    },
    get reconnect_attempts() {
      return reconnect_attempts
    },
    get reconnect_count() {
      return reconnect_count
    },
    get fds() {
      return fds_enabled
    },
    call,
    call_with_fds,
    send,
    send_with_fds,
    emit,
    on,
    pump,
    request_name,
    release_name,
    get_property,
    set_property,
    get_all_properties,
    reconnect,
    close,
  }
  return api
}
