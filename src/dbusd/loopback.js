import { waitAny } from 'rt:os'
import { concat_bytes } from './util.js'
const EMPTY = new Uint8Array(0)
const resolve_peer = (options) => {
  if (options.peer_cred !== undefined) {
    return typeof options.peer_cred === 'function' ? options.peer_cred() : options.peer_cred
  }
  if (options.peer !== undefined) return options.peer
  return { pid: options.pid ?? 1000, uid: options.uid ?? 1000, gid: options.gid ?? 1000 }
}
const write_limit_of = (value) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : Infinity)
export const create_link = (options = {}) => {
  const activity = typeof options.on_activity === 'function' ? options.on_activity : () => {}
  const state = {
    input: [],
    output: [],
    received_fds: [],
    closed_fds: [],
    server_closed: false,
    client_closed: false,
    eof: false,
    writable: options.writable !== false,
    write_limit: write_limit_of(options.write_limit),
    peer: resolve_peer(options),
    on_close_fd: typeof options.on_close_fd === 'function' ? options.on_close_fd : null,
  }
  const record_close_fd = (fd) => {
    state.closed_fds.push(fd)
    if (state.on_close_fd !== null) state.on_close_fd(fd)
  }
  const server = {
    get closed() {
      return state.server_closed
    },
    poll: () => !state.server_closed && (state.input.length > 0 || state.eof),
    read: () => {
      if (state.input.length === 0) return state.eof ? null : EMPTY
      const entry = state.input.shift()
      return entry.fds.length > 0 ? { bytes: entry.bytes, fds: entry.fds } : entry.bytes
    },
    write: (bytes, fds = []) => {
      if (state.server_closed || state.client_closed) return new Error('dbusd: loopback connection is closed')
      if (!state.writable) return 0
      const count = Math.min(bytes.length, state.write_limit)
      if (count > 0) {
        state.output.push(bytes.slice(0, count))
        if (fds.length > 0) state.received_fds.push(...fds)
      }
      return count
    },
    peer_cred: () => state.peer,
    close_fd: record_close_fd,
    close: () => {
      state.server_closed = true
      activity()
      return undefined
    },
  }
  const client = {
    get closed() {
      return state.server_closed || state.client_closed
    },
    get connected() {
      return !(state.server_closed || state.client_closed)
    },
    get closed_fds() {
      return [...state.closed_fds]
    },
    send: (bytes, fds = []) => {
      if (state.server_closed || state.client_closed || state.eof) return false
      state.input.push({ bytes: bytes.slice(), fds: [...fds] })
      activity()
      return true
    },
    push: (bytes, fds = []) => client.send(bytes, fds),
    take: () => {
      const out = concat_bytes(state.output)
      state.output = []
      return out
    },
    take_fds: () => {
      const out = state.received_fds
      state.received_fds = []
      return out
    },
    pending: () => state.output.reduce((sum, part) => sum + part.length, 0),
    close: () => {
      state.client_closed = true
      state.eof = true
      state.output = []
      activity()
      return undefined
    },
    set_writable: (value) => {
      state.writable = value === true
    },
    set_write_limit: (value) => {
      state.write_limit = write_limit_of(value)
    },
  }
  return { server, client }
}
export const create_loopback_transport = (options = {}) => {
  const accepts = []
  const closed_fds = []
  const waiters = new Set()
  let closed = false
  const notify = () => {
    for (const finish of [...waiters]) finish('activity')
  }
  const wait_activity = async (timeout_ms, signal = null) => {
    if (signal?.aborted === true) return 'aborted'
    const bounded = timeout_ms !== undefined && timeout_ms !== null && Number.isFinite(timeout_ms)
    const controller = new AbortController()
    const on_abort = () => controller.abort()
    signal?.addEventListener?.('abort', on_abort, { once: true })
    let waiter = null
    const activity = new Promise((resolve) => {
      waiter = () => {
        controller.abort()
        resolve('activity')
      }
      waiters.add(waiter)
    })
    const paused = bounded
      ? waitAny([], { signal: controller.signal, timeout: Math.max(0, Math.ceil(timeout_ms)) }).then(
        () => (signal?.aborted === true ? 'aborted' : 'timeout'),
        () => (signal?.aborted === true ? 'aborted' : 'timeout'),
      )
      : new Promise((resolve) => {
        if (signal?.aborted === true) {
          resolve('aborted')
          return
        }
        signal?.addEventListener?.('abort', () => resolve('aborted'), { once: true })
      })
    const outcome = await Promise.race([activity, paused])
    waiters.delete(waiter)
    signal?.removeEventListener?.('abort', on_abort)
    return outcome
  }
  const close_fd = (fd) => {
    closed_fds.push(fd)
    if (typeof options.on_close_fd === 'function') options.on_close_fd(fd)
  }
  const connect = (connect_options = {}) => {
    const link = create_link({ ...options, ...connect_options, on_close_fd: close_fd, on_activity: notify })
    if (closed) {
      link.client.close()
      return link.client
    }
    accepts.push(link.server)
    notify()
    return link.client
  }
  return {
    get closed() {
      return closed
    },
    get pending() {
      return accepts.length
    },
    get closed_fds() {
      return [...closed_fds]
    },
    poll: () => accepts.length > 0,
    accept: () => accepts.shift() ?? null,
    connect,
    close_fd,
    wait_activity,
    close: () => {
      closed = true
      accepts.length = 0
      notify()
      return undefined
    },
  }
}
