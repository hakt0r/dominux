const EMPTY = new Uint8Array(0)

const concat_bytes = (parts) => {
  if (parts.length === 0) return EMPTY
  if (parts.length === 1) return parts[0]
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const resolve_peer = (options) => {
  if (options.peer_cred !== undefined) {
    return typeof options.peer_cred === 'function' ? options.peer_cred() : options.peer_cred
  }
  if (options.peer !== undefined) return options.peer
  return {
    pid: options.pid ?? 1000,
    uid: options.uid ?? 1000,
    gid: options.gid ?? 1000,
  }
}

export const create_link = (options = {}) => {
  const state = {
    input: [],
    output: [],
    received_fds: [],
    closed_fds: [],
    server_closed: false,
    client_closed: false,
    eof: false,
    writable: options.writable !== false,
    write_limit: Number.isFinite(options.write_limit) ? Math.max(0, Math.floor(options.write_limit)) : Infinity,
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
      if (state.input.length > 0) {
        const entry = state.input.shift()
        return entry.fds.length > 0 ? { bytes: entry.bytes, fds: entry.fds } : entry.bytes
      }
      if (state.eof) return null
      return EMPTY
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
      return undefined
    },
    set_writable: (value) => {
      state.writable = value === true
    },
    set_write_limit: (value) => {
      state.write_limit = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : Infinity
    },
  }

  return { server, client }
}

export const create_loopback_transport = (options = {}) => {
  const accepts = []
  const closed_fds = []
  let closed = false
  const close_fd = (fd) => {
    closed_fds.push(fd)
    if (typeof options.on_close_fd === 'function') options.on_close_fd(fd)
  }
  const connect = (connect_options = {}) => {
    const link = create_link({ ...options, ...connect_options, on_close_fd: close_fd })
    if (closed) {
      link.client.close()
      return link.client
    }
    accepts.push(link.server)
    return link.client
  }
  const transport = {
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
    close: () => {
      closed = true
      accepts.length = 0
      return undefined
    },
  }
  return transport
}
