import { attempt, noop, the_error } from '../async.js'
import { build_message, message_length, parse_message } from './message.js'
import { reconnect_delay, reconnect_exhausted } from './reconnect.js'
import { concat_bytes } from './socket.js'
import {
  BUS_FIELDS,
  clock_of,
  CLOSED,
  create_rule_handler,
  deferred,
  deliver,
  hello_over,
  matches,
  message_info,
  no_reply_error,
  reply_error,
  resolve_link,
  restore_subscriptions,
  settle,
} from './bus-support.js'
import { get_all_properties, get_property, set_property } from './bus-properties.js'
export const create_bus = (initial_link, default_timeout, fds_enabled = false, setup = {}) => {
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
  let reader = null
  let legacy_wanted = false
  let dispatched_pending = 0
  const listeners = new Set()
  const pending = new Map()
  const rules = []
  const names = new Map()
  const alive = () => !closed && link !== null && link.closed !== true
  const notify = (reason = 'change') => {
    for (const listener of [...listeners]) {
      try {
        listener(reason)
      } catch {
        noop()
      }
    }
  }
  const subscribe = (listener) => {
    if (typeof listener !== 'function') return noop
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  const wait_event = ({ timeout = null, signal = null } = {}) => {
    if (closed) return Promise.resolve('closed')
    if (signal?.aborted === true) return Promise.resolve('aborted')
    return new Promise((resolve) => {
      let settled = false
      let timer = null
      const finish = (reason) => {
        if (settled) return
        settled = true
        listeners.delete(listener)
        if (timer !== null) time.clearTimeout(timer)
        signal?.removeEventListener?.('abort', on_abort)
        resolve(reason)
      }
      const listener = (reason) => finish(reason ?? 'event')
      const on_abort = () => finish('aborted')
      listeners.add(listener)
      signal?.addEventListener?.('abort', on_abort, { once: true })
      if (timeout !== null && timeout !== undefined) {
        const ms = Number(timeout)
        if (Number.isFinite(ms)) timer = time.setTimeout(() => finish('timeout'), Math.max(0, ms))
      }
    })
  }
  const wait_deadline = (promise, ms) => new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (value) => {
      if (settled) return
      settled = true
      if (timer !== null) time.clearTimeout(timer)
      resolve(value)
    }
    timer = time.setTimeout(() => finish('timeout'), Math.max(0, ms))
    Promise.resolve(promise).then((value) => finish(value), () => finish('error'))
  })
  const close_received = (fds, target = link ?? initial_link) => {
    if (!Array.isArray(fds) || fds.length === 0 || typeof target?.close_fd !== 'function') return
    for (const fd of fds) attempt(() => target.close_fd(fd))
  }
  const next_serial = () => {
    serial = serial >= 0xffffffff ? 1 : serial + 1
    return serial
  }
  const take_pending = () => {
    const count = dispatched_pending
    dispatched_pending = 0
    return count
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
  const stop_reader = (target = null) => {
    if (reader === null) return
    if (target !== null && reader.link !== target) return
    const current = reader
    reader = null
    try {
      current.stop?.()
    } catch {
      noop()
    }
  }
  const shutdown = () => {
    if (closed) return
    closed = true
    clear_reconnect_timer()
    reconnect_at = null
    stop_reader()
    reject_pending(new Error(CLOSED))
    rules.length = 0
    names.clear()
    close_received(fd_pool)
    fd_pool = []
    notify('closed')
  }
  const arm_reconnect = () => {
    if (closed || policy === null || open_factory === null || reconnect_timer !== null) return
    if (reconnect_exhausted(policy, reconnect_attempts + 1)) return
    const delay = Math.max(0, (reconnect_at ?? time.now()) - time.now())
    reconnect_timer = time.setTimeout(() => {
      reconnect_timer = null
      reconnect_at = null
      const task = attempt_reconnect()
      notify('reconnect-timer')
      task.catch(noop)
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
    stop_reader(dead)
    close_received(fd_pool, dead)
    fd_pool = []
    reject_pending(new Error(CLOSED))
    if (typeof dead.close === 'function') attempt(() => dead.close())
    schedule_reconnect()
    notify('disconnect')
  }
  const on_link_dead = (target) => {
    if (link !== target) return
    drop_link()
  }
  const write_on = async (target, fields, fds_override = null) => {
    if (target === null || target === undefined || target.closed === true) return new Error(CLOSED)
    const { fds: field_fds = [], ...rest } = fields
    const fds = Array.isArray(fds_override) ? fds_override : (Array.isArray(field_fds) ? field_fds : [])
    const value = rest.serial === undefined ? next_serial() : rest.serial
    const message = { ...rest, serial: value }
    if (fds.length > 0 && message.unixFds === undefined) message.unixFds = fds.length
    const bytes = build_message(message)
    const sent = await (fds.length > 0 ? target.send(bytes, fds) : target.send(bytes)).catch(the_error)
    return sent instanceof Error ? sent : value
  }
  const send_fields = async (fields, fds_override = null) => {
    if (closed) return new Error(CLOSED)
    if (!alive()) {
      if (link !== null && link.closed === true) drop_link()
      return new Error(CLOSED)
    }
    if (typeof link.start_reader !== 'function') legacy_wanted = true
    ensure_reader(link)
    return write_on(link, fields, fds_override)
  }
  const restore = (target) => restore_subscriptions(write_on, target, rules, names)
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
        await attempt(() => opened.close())
        return new Error(CLOSED)
      }
      const name = await hello_over(opened, default_timeout)
      if (name instanceof Error) {
        await attempt(() => opened.close())
        return fail_reconnect(name)
      }
      link = opened
      unique_name = name
      buffer = new Uint8Array(0)
      fd_pool = []
      reconnect_attempts = 0
      reconnect_count += 1
      last_reconnect_error = null
      ensure_reader(opened)
      const restored = await restore(opened)
      if (restored instanceof Error) {
        drop_link()
        return restored
      }
      if (typeof on_reconnect === 'function') {
        attempt(() => on_reconnect({ bus: api, unique_name, count: reconnect_count }))
      }
      return true
    })().finally(() => {
      reconnect_promise = null
      notify('reconnect')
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
      const left = deadline - Date.now()
      if (left <= 0) return last_reconnect_error ?? new Error(CLOSED)
      if (reconnect_promise !== null) {
        await wait_deadline(reconnect_promise, left)
      } else if (reconnect_at === null || time.now() >= reconnect_at) {
        await attempt_reconnect().catch(the_error)
      }
      if (alive()) return link
      if (closed) return new Error(CLOSED)
      if (reconnect_promise === null && reconnect_exhausted(policy, reconnect_attempts + 1)) {
        return last_reconnect_error ?? new Error(CLOSED)
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) return last_reconnect_error ?? new Error(CLOSED)
      const wait_ms = reconnect_at === null
        ? remaining
        : Math.min(remaining, Math.max(0, reconnect_at - time.now()))
      if (wait_ms > 0) await wait_event({ timeout: wait_ms })
      else await Promise.resolve()
    }
  }
  const settle_reply = (message) => {
    const entry = pending.get(message.fields.replySerial)
    if (entry === undefined) return 0
    pending.delete(message.fields.replySerial)
    if (message.type === 'error') {
      close_received(message.fds)
      settle(entry, reply_error(message))
    } else {
      settle(entry, { body: message.body, fds: Array.isArray(message.fds) ? message.fds : [] })
    }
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
      const message = parse_message(buffer.subarray(0, total))
      buffer = buffer.subarray(total)
      if (message instanceof Error) continue
      const expected = Number.isInteger(message.fields.unixFds) ? message.fields.unixFds : 0
      message.fds = expected > 0 ? fd_pool.splice(0, expected) : []
      count += dispatch(message)
    }
    return count
  }
  const pull = (target) => {
    if (closed || target === null || target === undefined || link !== target) return 0
    const fresh = typeof target.take === 'function' ? target.take() : new Uint8Array(0)
    const received = typeof target.take_fds === 'function' ? target.take_fds() : []
    if (Array.isArray(received) && received.length > 0) fd_pool.push(...received)
    if (fresh === undefined || fresh === null || fresh.length === 0) return 0
    buffer = concat_bytes([buffer, fresh])
    const count = drain()
    if (count > 0) {
      dispatched_pending += count
      notify('message')
    }
    return count
  }
  const start_legacy_reader = (target) => {
    if (typeof target.wait_readable !== 'function') return
    const token = { stopped: false }
    reader = { link: target, kind: 'legacy', stop: () => { token.stopped = true } }
    const loop = async () => {
      while (!token.stopped && !closed && link === target) {
        if (target.closed === true) {
          on_link_dead(target)
          return
        }
        const result = await Promise.resolve().then(() => target.wait_readable()).catch(the_error)
        if (token.stopped || closed || link !== target) return
        if (result instanceof Error) {
          on_link_dead(target)
          return
        }
        if (result === false) await wait_event({ timeout: 0 })
        pull(target)
        if (link !== target) return
        if (target.closed === true) {
          on_link_dead(target)
          return
        }
      }
    }
    Promise.resolve().then(loop).catch(noop)
  }
  const ensure_reader = (target = link) => {
    if (closed || target === null || target === undefined || link !== target) return
    if (reader !== null && reader.link === target) return
    stop_reader()
    if (typeof target.start_reader === 'function') {
      const token = { stopped: false }
      reader = { link: target, kind: 'socket', stop: () => { token.stopped = true } }
      target.start_reader((status, error) => {
        if (token.stopped || closed || link !== target) return
        if (status === 'data') {
          pull(target)
          return
        }
        if (status === 'timeout') return
        if (status === 'error' && error instanceof Error) last_reconnect_error = error
        on_link_dead(target)
      })
      return
    }
    if (legacy_wanted === true) start_legacy_reader(target)
  }
  const pump = async (options = {}) => {
    const timeout = options.timeout ?? 0
    const until = options.until ?? null
    const deadline = Date.now() + Math.max(0, timeout)
    let count = take_pending()
    while (!closed) {
      if (until !== null && until()) break
      if (link !== null && link.closed === true) drop_link()
      const left = deadline - Date.now()
      const target = link
      if (target === null) {
        if (left <= 0) break
        await wait_event({ timeout: left })
        count += take_pending()
        continue
      }
      const direct = typeof target.start_reader !== 'function' && (reader === null || reader.link !== target)
      if (direct) {
        pull(target)
        count += take_pending()
        if (until !== null && until()) break
        if (link !== target) continue
        if (target.closed === true) {
          on_link_dead(target)
          continue
        }
        const remaining = deadline - Date.now()
        if (remaining <= 0) break
        if (typeof target.wait_readable !== 'function') break
        const result = await Promise.resolve().then(() => target.wait_readable(Math.max(1, Math.ceil(remaining))))
          .catch(the_error)
        if (result instanceof Error) {
          on_link_dead(target)
          continue
        }
        pull(target)
        count += take_pending()
        if (until !== null && until()) break
        if (link !== target) continue
        if (target.closed === true) {
          on_link_dead(target)
          continue
        }
        if (Date.now() >= deadline) break
        continue
      }
      pull(target)
      count += take_pending()
      if (until !== null && until()) break
      if (left <= 0) break
      const outcome = await wait_event({ timeout: left })
      count += take_pending()
      if (outcome === 'closed') break
    }
    return count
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
    const left = deadline - Date.now()
    if (left <= 0) {
      if (!entry.settled) {
        pending.delete(target)
        settle(entry, no_reply_error(request.member, timeout))
      }
      return entry.promise.catch(the_error)
    }
    const timer = time.setTimeout(() => {
      if (entry.settled) return
      pending.delete(target)
      settle(entry, no_reply_error(request.member, timeout))
    }, left)
    const result = await entry.promise.catch(the_error)
    time.clearTimeout(timer)
    return result
  }
  const call = async (request = {}) => {
    const result = await call_result(request)
    if (result instanceof Error) return result
    close_received(result.fds)
    return result.body
  }
  const call_with_fds = async (request = {}) => {
    const result = await call_result(request)
    return result instanceof Error ? result : { body: result.body, fds: result.fds }
  }
  const send = (fields = {}) => send_fields({ type: 'method_call', ...fields })
  const emit = (fields = {}) => send_fields({ type: 'signal', ...fields })
  const send_with_fds = (fields = {}, fds = []) => send_fields({ type: 'method_call', ...fields }, fds)
  const on = create_rule_handler(rules, send_fields)
  const request_name = async (name, flags = 0) => {
    const reply = await call({ ...BUS_FIELDS, member: 'RequestName', signature: 'su', body: [name, flags] })
    if (reply instanceof Error) return reply
    if (reply[0] === 1 || reply[0] === 2 || reply[0] === 4) names.set(name, flags)
    return { code: reply[0] }
  }
  const release_name = async (name) => {
    const reply = await call({ ...BUS_FIELDS, member: 'ReleaseName', signature: 's', body: [name] })
    if (reply instanceof Error) return reply
    names.delete(name)
    return { code: reply[0] }
  }
  const reconnect = async (override = null) => {
    if (closed) return new Error(CLOSED)
    if (alive()) return true
    const given = override !== null && typeof override === 'object' && Object.hasOwn(override, 'transport')
      ? override.transport
      : override
    return attempt_reconnect(given ?? null)
  }
  const close_fd = async (fd) => {
    const target = link ?? initial_link
    if (target === null || target === undefined || typeof target.close_fd !== 'function') return
    await attempt(() => target.close_fd(fd))
  }
  const close = async () => {
    if (closed) return
    const target = link
    shutdown()
    link = null
    if (target !== null && target !== undefined && typeof target.close === 'function') {
      await attempt(() => target.close())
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
    wait_event,
    subscribe,
    request_name,
    release_name,
    get_property: (options) => get_property(call, options),
    set_property: (options) => set_property(call, options),
    get_all_properties: (options) => get_all_properties(call, options),
    close_fd,
    reconnect,
    close,
  }
  ensure_reader(initial_link)
  return api
}
