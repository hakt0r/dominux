import { unix } from 'rt:net'
import { FD, waitAny } from 'rt:os'
import { noop, the_error } from '../async.js'
import { parse_address } from './address.js'
const MAX_FDS = 16
const SEND_DEADLINE_MS = 5000
const CLOSED = 'dbus: the bus closed the connection'
const ENDED = Symbol('dbus.ended')
const READ_EVENTS = FD.READABLE | FD.ERROR | FD.HANGUP | FD.PEER_HANGUP
export const concat_bytes = (parts) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}
export const sleep_ms = (ms) =>
  Promise.resolve(waitAny([], { timeout: Math.max(0, Math.ceil(Number(ms) || 0)) })).then(() => undefined)
const is_timeout = (error) => error instanceof Error && (error.name === 'TimeoutError' || error.code === 'ETIMEDOUT')
const is_abort = (error) => error instanceof Error && (error.name === 'AbortError' || error.code === 'ABORT_ERR')
const abort_error = () => Object.assign(new Error('dbus: operation aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
const bytes_of = (data) => {
  if (data === null || data === undefined) return new Uint8Array(0)
  if (typeof data.retain === 'function') return data.retain()
  if (data instanceof Uint8Array) return data.slice()
  return new Uint8Array(data)
}
const target_of = (endpoint) => {
  if (!endpoint || endpoint.transport !== 'unix') return new Error('dbus: only unix sockets are supported')
  const has_path = typeof endpoint.path === 'string' && endpoint.path !== ''
  const has_abstract = typeof endpoint.abstract === 'string' && endpoint.abstract !== ''
  if (has_path === has_abstract) return new Error('dbus: unix address needs exactly one of path or abstract')
  return has_path ? { path: endpoint.path } : { abstract: endpoint.abstract }
}
const label_of = (endpoint) => (typeof endpoint.path === 'string' ? endpoint.path : `@${endpoint.abstract}`)
const send_error = (error) => {
  if (is_timeout(error)) return new Error('dbus: send timed out')
  if (is_abort(error)) return new Error(CLOSED)
  const reason = typeof error?.message === 'string' ? error.message : String(error ?? 'unknown error')
  return Object.assign(new Error(`dbus: send failed: ${reason}`), { cause: error })
}
const create_socket = (sock, adapter, options = {}) => {
  const fds_enabled = options.fds === true
  const has_fd = Number.isInteger(sock.fd) && sock.fd >= 0
  const wait_any = typeof options.wait_any === 'function' ? options.wait_any : waitAny
  let buffer = new Uint8Array(0)
  let pending_fds = []
  let ended = false
  let disposed = false
  let send_chain = Promise.resolve()
  let recv_chain = Promise.resolve()
  let reader_controller = null
  let reader_task = null
  let active = null
  const queued = []
  const wait_controllers = new Set()
  const activity_waiters = new Set()
  const close_fd_handle = () => {
    if (typeof sock.closeFd === 'function') return sock.closeFd.bind(sock)
    if (typeof adapter.closeFd === 'function') return adapter.closeFd.bind(adapter)
    return null
  }
  const close_fd_now = (fd) => {
    const close = close_fd_handle()
    if (close === null || !Number.isInteger(fd) || fd < 0) return
    try {
      const result = close(fd)
      if (result && typeof result.catch === 'function') result.catch(noop)
    } catch {
      noop()
    }
  }
  const close_fd = (fd) => {
    const close = close_fd_handle()
    if (close === null) return Promise.resolve(new Error('dbus: cannot close fd'))
    return Promise.resolve()
      .then(() => close(fd))
      .then(() => undefined, the_error)
  }
  const notify_read = () => {
    for (const token of [...activity_waiters]) token.wake()
  }
  const wait_activity = (timeout) => {
    if (buffer.length > 0 || disposed || ended) return Promise.resolve(true)
    return new Promise((resolve) => {
      let settled = false
      const controller = new AbortController()
      const token = { wake: null }
      const finish = (value) => {
        if (settled) return
        settled = true
        activity_waiters.delete(token)
        controller.abort()
        resolve(value)
      }
      token.wake = () => finish(buffer.length > 0 || disposed || ended)
      activity_waiters.add(token)
      if (timeout === undefined || timeout === null) return
      const ms = Math.max(0, Math.ceil(Number(timeout) || 0))
      if (ms <= 0) {
        finish(buffer.length > 0 || disposed || ended)
        return
      }
      Promise.resolve()
        .then(() => wait_any([], { timeout: ms, signal: controller.signal }))
        .catch(noop)
        .then(() => finish(buffer.length > 0 || disposed || ended))
    })
  }
  const preempt_waits = () => {
    for (const controller of [...wait_controllers]) controller.abort()
  }
  const complete = (item, value, failed) => {
    if (active === item) active = null
    if (failed) item.reject(value)
    else item.resolve(value)
    advance()
  }
  const advance = () => {
    if (active !== null || disposed) return
    while (queued.length > 0) {
      const next = queued.shift()
      active = next
      Promise.resolve().then(next.run).then(
        (value) => complete(next, value, false),
        (error) => complete(next, error, true),
      )
      return
    }
  }
  const submit_op = (item, preempt) => {
    if (disposed || ended) {
      return item.kind === 'recv' ? Promise.resolve(ENDED) : Promise.reject(new Error(CLOSED))
    }
    if (preempt) {
      preempt_waits()
      if (
        active !== null && active.kind === 'recv' && active.preemptible === true &&
        typeof active.abort === 'function'
      ) active.abort()
    }
    return new Promise((resolve, reject) => {
      const entry = { ...item, resolve, reject }
      if (preempt) queued.unshift(entry)
      else queued.push(entry)
      advance()
    })
  }
  const submit_recv = ({ timeout, signal = null, preemptible }) => {
    const controller = new AbortController()
    const item = {
      kind: 'recv',
      preemptible,
      abort: () => controller.abort(),
      run: () => {
        if (disposed || ended) return Promise.resolve(ENDED)
        if (signal?.aborted) return Promise.reject(abort_error())
        if (preemptible && controller.signal.aborted) return Promise.reject(abort_error())
        const settings = {}
        if (timeout !== undefined && timeout !== null) {
          settings.timeout = Math.max(0, Math.ceil(Number(timeout) || 0))
        }
        if (preemptible) settings.signal = controller.signal
        return sock.recvmsg(settings)
      },
    }
    if (signal?.aborted) return Promise.reject(abort_error())
    const on_abort = () => controller.abort()
    signal?.addEventListener?.('abort', on_abort, { once: true })
    const task = submit_op(item, false)
    if (signal === null) return task
    return task.finally(() => signal.removeEventListener?.('abort', on_abort))
  }
  const absorb = (outcome) => {
    if (outcome === ENDED || outcome === null || outcome === undefined) {
      ended = true
      notify_read()
      return { status: 'ended' }
    }
    const bytes = bytes_of(outcome.data)
    const received = Array.isArray(outcome.fds) ? outcome.fds : []
    if (bytes.length === 0 && received.length === 0) {
      ended = true
      notify_read()
      return { status: 'ended' }
    }
    if (received.length > 0) {
      if (fds_enabled) pending_fds.push(...received)
      else for (const fd of received) close_fd_now(fd)
    }
    if (bytes.length > 0) buffer = concat_bytes([buffer, bytes])
    notify_read()
    return { status: 'data' }
  }
  const classify = (outcome) => {
    if (outcome instanceof Error) {
      if (is_timeout(outcome)) return { status: 'timeout' }
      if (is_abort(outcome)) return { status: 'cancelled' }
      ended = true
      notify_read()
      return { status: 'error', error: outcome }
    }
    return absorb(outcome)
  }
  const read_ready_once = async (timeout, signal, preemptible_wait) => {
    const controller = new AbortController()
    const on_abort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', on_abort, { once: true })
    }
    if (preemptible_wait) wait_controllers.add(controller)
    const settings = { signal: controller.signal }
    if (timeout !== undefined && timeout !== null) {
      settings.timeout = Math.max(0, Math.ceil(Number(timeout) || 0))
    }
    try {
      const ready = await Promise.resolve()
        .then(() => wait_any([{ fd: sock.fd, events: READ_EVENTS }], settings))
        .catch(the_error)
      if (disposed) return { status: 'cancelled' }
      if (ready instanceof Error) {
        if (is_abort(ready)) return { status: 'cancelled' }
        ended = true
        notify_read()
        return { status: 'error', error: ready }
      }
      if (!Array.isArray(ready) || ready.length === 0) return { status: 'timeout' }
      const outcome = await submit_recv({ timeout: 0, preemptible: false }).catch(the_error)
      if (disposed) return { status: 'cancelled' }
      return classify(outcome)
    } finally {
      signal?.removeEventListener?.('abort', on_abort)
      wait_controllers.delete(controller)
    }
  }
  const serialized_recv = (task) => {
    const run = recv_chain.then(task, task)
    recv_chain = run.then(noop, noop)
    return run
  }
  const receive_once = (timeout, signal, preemptible_wait) =>
    serialized_recv(async () => {
      if (disposed || ended) return { status: 'ended' }
      if (has_fd) return read_ready_once(timeout, signal, preemptible_wait)
      const outcome = await submit_recv({ timeout, signal, preemptible: true }).catch(the_error)
      if (disposed) return { status: 'cancelled' }
      return classify(outcome)
    })
  const send_task = (bytes, fds, timeout) => {
    const item = {
      kind: 'send',
      run: () => {
        if (disposed || ended) return Promise.reject(new Error(CLOSED))
        if (bytes.length === 0) return Promise.resolve(0)
        const settings = { timeout: Math.max(1, Math.ceil(Number(timeout) || 1)) }
        return sock.sendmsg(bytes, fds, settings)
      },
    }
    return submit_op(item, true)
  }
  const send_bytes = async (bytes, fds = []) => {
    if (disposed || ended) return new Error(CLOSED)
    const list = Array.isArray(fds) ? fds : []
    if (list.length > MAX_FDS) return new Error(`dbus: at most ${MAX_FDS} fds per message`)
    if (bytes.length === 0) return undefined
    const deadline = Date.now() + SEND_DEADLINE_MS
    let offset = 0
    let pending = list.slice()
    while (offset < bytes.length) {
      const left = deadline - Date.now()
      if (left <= 0) return new Error('dbus: send timed out')
      const chunk = offset === 0 ? bytes : bytes.subarray(offset)
      const written = await send_task(chunk, pending, left).catch(the_error)
      if (written instanceof Error) return send_error(written)
      if (!Number.isFinite(written) || written <= 0) return new Error(CLOSED)
      offset += written
      pending = []
    }
    return undefined
  }
  const send = (bytes, fds = []) => {
    const task = send_chain.then(() => send_bytes(bytes, fds), () => send_bytes(bytes, fds))
    send_chain = task.then(noop, noop)
    return task
  }
  const reader_active = () =>
    reader_task !== null && reader_controller !== null && !disposed && !ended
  const pump_readable = async () => {
    if (disposed || ended) return false
    if (buffer.length > 0) return true
    if (reader_active()) return false
    const result = await receive_once(0, null, true)
    return result.status === 'data' || result.status === 'ended' || result.status === 'error'
  }
  const start_reader = (sink = noop) => {
    if (reader_task !== null) return reader_task
    if (disposed || ended) return Promise.resolve()
    const controller = new AbortController()
    reader_controller = controller
    const emit = (status, error) => {
      try {
        sink(status, error)
      } catch {
        noop()
      }
    }
    const loop = async () => {
      while (!disposed && !ended && !controller.signal.aborted) {
        const outcome = await receive_once(null, controller.signal, false)
        if (disposed || ended || controller.signal.aborted) return
        if (outcome.status === 'timeout') continue
        if (outcome.status === 'cancelled') {
          if (disposed || ended || controller.signal.aborted) return
          continue
        }
        if (outcome.status === 'error') {
          ended = true
          notify_read()
          emit('error', outcome.error)
          return
        }
        if (outcome.status === 'ended') {
          emit('ended')
          return
        }
        if (outcome.status === 'data') emit('data')
      }
    }
    reader_task = loop().catch((error) => {
      if (!controller.signal.aborted && !disposed) {
        ended = true
        notify_read()
        emit('error', error)
      }
    }).finally(() => {
      if (reader_controller === controller) reader_controller = null
    })
    return reader_task
  }
  const wait_readable = async (timeout) => {
    if (disposed || ended) return true
    if (buffer.length > 0) return true
    if (reader_active()) return wait_activity(timeout)
    const result = await receive_once(timeout, null, true)
    if (disposed) return true
    return result.status === 'data' || result.status === 'ended' || result.status === 'error'
  }
  const take = () => {
    const out = buffer
    buffer = new Uint8Array(0)
    return out
  }
  const unread = (bytes) => {
    if (bytes && bytes.length > 0) {
      buffer = concat_bytes([bytes, buffer])
      notify_read()
    }
  }
  const take_fds = () => {
    const out = pending_fds
    pending_fds = []
    return out
  }
  const close = async () => {
    if (disposed) return
    disposed = true
    ended = true
    notify_read()
    if (active?.kind === 'recv' && typeof active.abort === 'function') active.abort()
    for (const controller of [...wait_controllers]) controller.abort()
    wait_controllers.clear()
    const controller = reader_controller
    reader_controller = null
    if (controller !== null) controller.abort()
    const pending_reader = reader_task
    for (const entry of queued.splice(0)) {
      if (entry.kind === 'recv') entry.resolve(ENDED)
      else entry.reject(new Error(CLOSED))
    }
    for (const fd of pending_fds) close_fd_now(fd)
    pending_fds = []
    await recv_chain.catch(noop)
    await Promise.resolve().then(() => sock.close()).catch(noop)
    if (pending_reader !== null) await pending_reader.catch(noop)
  }
  return {
    get closed() {
      return disposed || ended
    },
    send,
    send_fds: send,
    start_reader,
    pump_readable,
    wait_readable,
    take,
    take_fds,
    unread,
    close,
    close_fd,
  }
}
export const open_socket = async (address, options = {}) => {
  const endpoint = typeof address === 'string' ? parse_address(address) : address
  if (endpoint instanceof Error) return endpoint
  const target = target_of(endpoint)
  if (target instanceof Error) return target
  const adapter = options.unix ?? unix
  const connect = typeof adapter?.connect === 'function' ? adapter.connect.bind(adapter) : null
  if (connect === null) return new Error('dbus: unix socket adapter is unavailable')
  const sock = await Promise.resolve().then(() => connect(target)).catch(the_error)
  if (sock instanceof Error) return new Error(`dbus: connect ${label_of(endpoint)} failed: ${sock.message}`)
  if (sock === null || sock === undefined) return new Error(`dbus: connect ${label_of(endpoint)} failed`)
  return create_socket(sock, adapter, options)
}
