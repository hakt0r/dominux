// transport — injectable socket transport contract and in-memory fake transport.

const DEFAULT_UID = 1000

export const create_memory_transport = (options = {}) => {
  const listeners = new Map()
  const states = new Map()
  const default_uid = Number.isInteger(options.peer_uid) ? options.peer_uid : DEFAULT_UID
  let next_id = 1
  let signalled = false
  let waiters = []

  const wake = () => {
    signalled = true
    const pending = waiters
    waiters = []
    for (const waiter of pending) {
      if (waiter.timer !== null) clearTimeout(waiter.timer)
      waiter.resolve(true)
    }
  }

  const listen = (name, listen_options = {}) => {
    if (listeners.has(name) && listeners.get(name).closed !== true) return name
    listeners.set(name, {
      id: name,
      name,
      options: listen_options,
      pending: [],
      closed: false,
    })
    return name
  }

  const accept = (listener_id) => {
    const listener = listeners.get(listener_id)
    if (listener === undefined || listener.closed) return null
    return listener.pending.shift() ?? null
  }

  const connect = (listener_id, connect_options = {}) => {
    const listener = listeners.get(listener_id)
    if (listener === undefined || listener.closed) return new Error('audio: listener not found')
    const handle = {
      id: next_id,
      listener: listener_id,
      peer_uid: Number.isInteger(connect_options.peer_uid) ? connect_options.peer_uid : default_uid,
    }
    next_id += 1
    states.set(handle, {
      inbound: [],
      outbound: [],
      closed: false,
      peer_closed: false,
      write_limit: connect_options.write_limit ?? Infinity,
      write_error: null,
    })
    listener.pending.push(handle)
    wake()
    return handle
  }

  const read = (handle, max) => {
    const state = states.get(handle)
    if (state === undefined) return new Error('audio: unknown connection')
    if (state.closed) return { eof: true }
    if (state.inbound.length === 0) {
      return state.peer_closed ? { eof: true } : null
    }
    const head = state.inbound[0]
    const take = Math.min(max, head.bytes.length)
    const bytes = head.bytes.slice(0, take)
    const fds = take >= head.bytes.length ? head.fds : []
    if (take >= head.bytes.length) state.inbound.shift()
    else {
      head.bytes = head.bytes.slice(take)
      head.fds = []
    }
    return { bytes, fds }
  }

  const outbound_segments = (bytes, ancillaries) => {
    const anchors = [...ancillaries]
      .filter((entry) => entry.offset >= 0 && entry.offset < bytes.length && entry.fds.length > 0)
      .sort((left, right) => left.offset - right.offset)
    if (anchors.length === 0) return [{ bytes: bytes.slice(), fds: [] }]
    const segments = []
    let cursor = 0
    for (let index = 0; index < anchors.length; index += 1) {
      const anchor = anchors[index]
      if (anchor.offset > cursor) {
        segments.push({ bytes: bytes.slice(cursor, anchor.offset), fds: [] })
      }
      const end = anchors[index + 1]?.offset ?? bytes.length
      segments.push({ bytes: bytes.slice(anchor.offset, end), fds: [...anchor.fds] })
      cursor = end
    }
    if (cursor < bytes.length) segments.push({ bytes: bytes.slice(cursor), fds: [] })
    return segments
  }

  const write = (handle, bytes, ancillaries = []) => {
    const state = states.get(handle)
    if (state === undefined) return new Error('audio: unknown connection')
    if (state.write_error instanceof Error) return state.write_error
    if (state.closed) return 0
    const limit = Number.isFinite(state.write_limit) ? Math.max(0, state.write_limit) : bytes.length
    const accepted = Math.min(bytes.length, limit)
    if (accepted === 0) return 0
    for (const segment of outbound_segments(bytes.subarray(0, accepted), ancillaries)) {
      state.outbound.push(segment)
    }
    wake()
    return accepted
  }

  const close = (handle) => {
    const state = states.get(handle)
    if (state === undefined) return null
    state.closed = true
    wake()
    return null
  }

  const close_listener = (listener_id) => {
    const listener = listeners.get(listener_id)
    if (listener !== undefined) listener.closed = true
    return null
  }

  const peer_uid = (handle) => {
    const state = states.get(handle)
    return state === undefined ? null : handle.peer_uid
  }

  const poll = (timeout_ms) => {
    if (signalled) {
      signalled = false
      return Promise.resolve(true)
    }
    if (!Number.isFinite(timeout_ms) || timeout_ms <= 0) return Promise.resolve(false)
    return new Promise((resolve) => {
      const waiter = { resolve, timer: null }
      waiter.timer = setTimeout(() => {
        waiters = waiters.filter((entry) => entry !== waiter)
        resolve(false)
      }, timeout_ms)
      waiters.push(waiter)
    })
  }

  const client_write = (handle, bytes, fds = []) => {
    const state = states.get(handle)
    if (state === undefined) return new Error('audio: unknown connection')
    if (state.closed) return new Error('audio: connection closed')
    state.inbound.push({ bytes: bytes.slice(), fds: [...fds] })
    wake()
    return null
  }

  const client_receive = (handle, max = Infinity) => {
    const state = states.get(handle)
    if (state === undefined) return null
    if (state.outbound.length === 0) {
      return state.closed ? { bytes: new Uint8Array(0), fds: [], eof: true } : null
    }
    const head = state.outbound[0]
    const take = Math.min(head.bytes.length, max)
    const bytes = head.bytes.slice(0, take)
    if (take >= head.bytes.length) state.outbound.shift()
    else state.outbound[0] = { bytes: head.bytes.slice(take), fds: [] }
    const fds = take >= head.bytes.length ? head.fds : head.fds
    if (take < head.bytes.length) state.outbound[0].fds = []
    return { bytes, fds: [...fds] }
  }

  const set_write_limit = (handle, limit) => {
    const state = states.get(handle)
    if (state === undefined) return new Error('audio: unknown connection')
    state.write_limit = limit
    return null
  }

  const set_write_error = (handle, error) => {
    const state = states.get(handle)
    if (state === undefined) return new Error('audio: unknown connection')
    state.write_error = error instanceof Error ? error : null
    return null
  }

  const client_close = (handle) => {
    const state = states.get(handle)
    if (state === undefined) return null
    state.peer_closed = true
    wake()
    return null
  }

  const pending = (handle) => {
    const state = states.get(handle)
    return state === undefined ? 0 : state.inbound.reduce((sum, entry) => sum + entry.bytes.length, 0)
  }

  const outbound_bytes = (handle) => {
    const state = states.get(handle)
    return state === undefined ? 0 : state.outbound.reduce((sum, entry) => sum + entry.bytes.length, 0)
  }

  return {
    kind: 'memory',
    listen,
    accept,
    read,
    write,
    poll,
    close,
    close_listener,
    peer_uid,
    connect,
    client_write,
    client_receive,
    client_close,
    set_write_limit,
    set_write_error,
    pending,
    outbound_bytes,
  }
}
