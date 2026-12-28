// mesh — nonblocking TCP and Unix sockets straight from libc through rt:ffi.
// Kept separate from shim.js so the mesh worker and CLI never dlopen GTK.

import { dlopen, isPointer, pointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'

const AF_UNIX = 1
const AF_INET = 2
const SOCK_STREAM = 1
const SOCK_NONBLOCK = 0x800
const SOCK_CLOEXEC = 0x80000
const SOL_SOCKET = 1
const SO_REUSEADDR = 2
const SO_ERROR = 4
const IPPROTO_TCP = 6
const TCP_NODELAY = 1
const MSG_NOSIGNAL = 0x4000
const F_GETFL = 3
const F_SETFL = 4
const O_NONBLOCK = 0x800
const POLLOUT = 4
const SUNADDR_MAX = 108
const SA_IN_BYTES = 16
const POLLFD_BYTES = 8
const RECV_BYTES = 65536
const SEND_BYTES = 65536
const DEFAULT_TIMEOUT_MS = 5000
const LIBRARY = 'libc.so.6'

const SYMBOLS = Object.freeze({
  socket: 'i32(i32,i32,i32)',
  bind: 'i32(i32,ptr,i32)',
  listen: 'i32(i32,i32)',
  accept4: 'i32(i32,ptr,ptr,i32)',
  connect: 'i32(i32,ptr,i32)',
  getsockname: 'i32(i32,ptr,ptr)',
  getpeername: 'i32(i32,ptr,ptr)',
  getsockopt: 'i32(i32,i32,i32,ptr,ptr)',
  setsockopt: 'i32(i32,i32,i32,ptr,i32)',
  recv: 'i64(i32,ptr,i64,i32)',
  send: 'i64(i32,ptr,i64,i32)',
  poll: 'i32(ptr,i64,i32)',
  close: 'i32(i32)',
  malloc: 'ptr(i64)',
  free: 'void(ptr)',
  chmod: 'i32(str,i32)',
  unlink: 'i32(str)',
  fcntl: 'i32(i32,i32,i32)',
  errno_location: 'ptr()',
  strerror: 'ptr(i32)',
})

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const the_error = (error) => error
const the_noop = () => {}
const null_pointer = () => null
const NULL_POINTER = pointer(0)
const is_null = (value) => !isPointer(value) || pointerHandle(value) === 0

let loading = null
let backend = null

const bind_symbols = async (lib) => {
  const entries = await Promise.all(
    Object.entries(SYMBOLS).map(async ([key, signature]) => [key, await lib.symbol(key === 'errno_location' ? '__errno_location' : key, signature).catch(the_error)]),
  )
  const failed = entries.find(([, symbol]) => symbol instanceof Error)
  if (failed !== undefined) throw failed[1]
  return Object.fromEntries(entries)
}

const open_libc = async (library) => {
  const lib = await dlopen(library).catch(the_error)
  if (lib instanceof Error) throw lib
  const calls = await bind_symbols(lib).catch(async (error) => {
    await lib.close().catch(the_noop)
    throw error
  })
  return { lib, calls }
}

const errno_of = async (calls) => {
  const ptr = await calls.errno_location.call().catch(null_pointer)
  if (is_null(ptr)) return -1
  const bytes = await readMemory(ptr, 4).catch(null_pointer)
  return bytes === null ? -1 : new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true)
}

const strerror_text = async (calls, code) => {
  const ptr = await calls.strerror.call(code).catch(null_pointer)
  if (is_null(ptr)) return `errno ${code}`
  const bytes = await readMemory(ptr, 128).catch(null_pointer)
  if (bytes === null) return `errno ${code}`
  const end = bytes.indexOf(0)
  return decoder.decode(end < 0 ? bytes : bytes.subarray(0, end))
}

const libc_error = async (calls, label, code) => new Error(`${label}: ${await strerror_text(calls, code)} (errno ${code})`)

const current_error = async (calls, label) => libc_error(calls, label, await errno_of(calls))

const alloc_bytes = async (calls, bytes) => {
  const ptr = await calls.malloc.call(BigInt(bytes.length)).catch(null_pointer)
  if (is_null(ptr)) return new Error('mesh backend: malloc failed')
  await writeMemory(ptr, bytes)
  return ptr
}

const with_block = async (calls, bytes, fn) => {
  const ptr = await alloc_bytes(calls, bytes)
  if (ptr instanceof Error) return ptr
  const result = await fn(ptr)
  await calls.free.call(ptr).catch(the_noop)
  return result
}

const int_bytes = (value) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setInt32(0, value, true)
  return bytes
}

const ipv4_bytes = (host) => {
  const text = host === 'localhost' ? '127.0.0.1' : String(host ?? '')
  const parts = text.split('.')
  if (parts.length !== 4) return null
  const out = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const value = Number(part)
    if (value < 0 || value > 255) return null
    out.push(value)
  }
  return out
}


const sockaddr_in = (ipv4, port) => {
  const bytes = new Uint8Array(SA_IN_BYTES)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, AF_INET, true)
  view.setUint16(2, port, false)
  bytes.set(ipv4, 4)
  return bytes
}

const sockaddr_un = (path) => {
  const encoded = encoder.encode(String(path ?? ''))
  if (encoded.length === 0 || encoded.length >= SUNADDR_MAX) return null
  const bytes = new Uint8Array(2 + SUNADDR_MAX)
  new DataView(bytes.buffer).setUint16(0, AF_UNIX, true)
  bytes.set(encoded, 2)
  return { bytes, length: 2 + encoded.length + 1 }
}

const read_port = async (calls, fd) => {
  const addr = await alloc_bytes(calls, new Uint8Array(SA_IN_BYTES))
  if (addr instanceof Error) return addr
  const len = await alloc_bytes(calls, int_bytes(SA_IN_BYTES))
  const result = len instanceof Error ? len : await call_port(calls, fd, addr, len)
  await calls.free.call(addr).catch(the_noop)
  if (!(len instanceof Error)) await calls.free.call(len).catch(the_noop)
  return result
}

const call_port = async (calls, fd, addr, len) => {
  const rc = await calls.getsockname.call(fd, addr, len)
  if (rc < 0) return current_error(calls, 'mesh backend: getsockname')
  const bytes = await readMemory(addr, SA_IN_BYTES)
  return new DataView(bytes.buffer, bytes.byteOffset, SA_IN_BYTES).getUint16(2, false)
}

const peer_address = async (calls, fd) => {
  const addr = await alloc_bytes(calls, new Uint8Array(SA_IN_BYTES))
  if (addr instanceof Error) return ''
  const len = await alloc_bytes(calls, int_bytes(SA_IN_BYTES))
  if (len instanceof Error) {
    await calls.free.call(addr).catch(the_noop)
    return ''
  }
  const rc = await calls.getpeername.call(fd, addr, len)
  const text = rc < 0 ? '' : await format_peer(calls, addr)
  await calls.free.call(addr).catch(the_noop)
  await calls.free.call(len).catch(the_noop)
  return text
}

const format_peer = async (calls, addr) => {
  const bytes = await readMemory(addr, SA_IN_BYTES)
  const view = new DataView(bytes.buffer, bytes.byteOffset, SA_IN_BYTES)
  if (view.getUint16(0, true) !== AF_INET) return ''
  return `${bytes[4]}.${bytes[5]}.${bytes[6]}.${bytes[7]}:${view.getUint16(2, false)}`
}

const set_option = (calls, fd, level, name, value) =>
  with_block(calls, int_bytes(value), async (ptr) => {
    const rc = await calls.setsockopt.call(fd, level, name, ptr, 4)
    return rc < 0 ? current_error(calls, 'mesh backend: setsockopt') : null
  })

const wait_writable = async (calls, fd, deadline) => {
  const poll = await alloc_bytes(calls, new Uint8Array(POLLFD_BYTES))
  if (poll instanceof Error) return poll
  const result = await poll_writable(calls, fd, poll, deadline)
  await calls.free.call(poll).catch(the_noop)
  return result
}

const poll_writable = async (calls, fd, poll, deadline) => {
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) return new Error('mesh backend: connect timed out')
    const bytes = new Uint8Array(POLLFD_BYTES)
    const view = new DataView(bytes.buffer)
    view.setInt32(0, fd, true)
    view.setInt16(4, POLLOUT, true)
    await writeMemory(poll, bytes)
    const rc = await calls.poll.call(poll, 1n, Math.min(remaining, 250))
    if (rc < 0) {
      const code = await errno_of(calls)
      if (code === EINTR) continue
      return libc_error(calls, 'mesh backend: poll', code)
    }
    if (rc > 0) return null
  }
}

const connect_socket = async (calls, fd, addr, length, deadline) => {
  const rc = await calls.connect.call(fd, addr, length)
  if (rc === 0) return null
  const waited = await wait_writable(calls, fd, deadline)
  return waited instanceof Error ? waited : socket_error(calls, fd)
}

const socket_error = async (calls, fd) => {
  const opt = await alloc_bytes(calls, new Uint8Array(4))
  if (opt instanceof Error) return opt
  const len = await alloc_bytes(calls, int_bytes(4))
  if (len instanceof Error) {
    await calls.free.call(opt).catch(the_noop)
    return len
  }
  const rc = await calls.getsockopt.call(fd, SOL_SOCKET, SO_ERROR, opt, len)
  const bytes = rc < 0 ? null : await readMemory(opt, 4).catch(null_pointer)
  await calls.free.call(opt).catch(the_noop)
  await calls.free.call(len).catch(the_noop)
  if (rc < 0) return current_error(calls, 'mesh backend: getsockopt')
  const code = bytes === null ? 0 : new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true)
  return code === 0 ? null : libc_error(calls, 'mesh backend: connect', code)
}

const new_socket = async (calls, family) => {
  const fd = await calls.socket.call(family, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0)
  return fd < 0 ? current_error(calls, 'mesh backend: socket') : fd
}

const close_fd = async (calls, fd) => {
  if (fd < 0) return
  await calls.close.call(fd).catch(the_noop)
}

const listen_tcp = async (calls, { host = '127.0.0.1', port = 7444, backlog = 128 } = {}) => {
  const ipv4 = ipv4_bytes(host)
  if (ipv4 === null) return new Error(`mesh backend: unsupported listen host ${JSON.stringify(host)}`)
  if (!Number.isInteger(port) || port < 0 || port > 65535) return new Error('mesh backend: invalid TCP port')
  const fd = await new_socket(calls, AF_INET)
  if (fd instanceof Error) return fd
  const failed = await prepare_tcp_listener(calls, fd, ipv4, port, backlog)
  if (failed !== null) {
    await close_fd(calls, fd)
    return failed
  }
  const bound = await read_port(calls, fd)
  if (bound instanceof Error) {
    await close_fd(calls, fd)
    return bound
  }
  return { ok: true, fd, host, port: bound }
}

const prepare_tcp_listener = async (calls, fd, ipv4, port, backlog) => {
  const reuse = await set_option(calls, fd, SOL_SOCKET, SO_REUSEADDR, 1)
  if (reuse instanceof Error) return reuse
  const addr = sockaddr_in(ipv4, port)
  const bound = await with_block(calls, addr, async (ptr) => {
    const rc = await calls.bind.call(fd, ptr, SA_IN_BYTES)
    return rc < 0 ? current_error(calls, 'mesh backend: bind') : null
  })
  if (bound instanceof Error) return bound
  const rc = await calls.listen.call(fd, backlog)
  return rc < 0 ? current_error(calls, 'mesh backend: listen') : null
}

const listen_unix = async (calls, { path, mode = 0o600, backlog = 16 } = {}) => {
  const sock = sockaddr_un(path)
  if (sock === null) return new Error('mesh backend: invalid unix socket path')
  const fd = await new_socket(calls, AF_UNIX)
  if (fd instanceof Error) return fd
  const failed = await prepare_unix_listener(calls, fd, path, sock, mode, backlog)
  if (failed !== null) {
    await close_fd(calls, fd)
    return failed
  }
  return { ok: true, fd, path }
}

const prepare_unix_listener = async (calls, fd, path, sock, mode, backlog) => {
  await calls.unlink.call(path).catch(the_noop)
  const bound = await with_block(calls, sock.bytes, async (ptr) => {
    const rc = await calls.bind.call(fd, ptr, sock.length)
    return rc < 0 ? current_error(calls, 'mesh backend: bind') : null
  })
  if (bound instanceof Error) return bound
  const rc = await calls.listen.call(fd, backlog)
  if (rc < 0) return current_error(calls, 'mesh backend: listen')
  const changed = await calls.chmod.call(path, mode)
  return changed < 0 ? current_error(calls, 'mesh backend: chmod') : null
}

const connect_tcp = async (calls, { host, port, timeout_ms = DEFAULT_TIMEOUT_MS } = {}) => {
  const ipv4 = ipv4_bytes(host)
  if (ipv4 === null) return new Error(`mesh backend: unsupported IPv4 connect host ${JSON.stringify(host)}`)
  if (!Number.isInteger(port) || port < 1 || port > 65535) return new Error('mesh backend: invalid TCP port')
  const fd = await new_socket(calls, AF_INET)
  if (fd instanceof Error) return fd
  const addr = sockaddr_in(ipv4, port)
  const deadline = Date.now() + timeout_ms
  const failed = await with_block(calls, addr, (ptr) => connect_socket(calls, fd, ptr, SA_IN_BYTES, deadline))
  if (failed instanceof Error) {
    await close_fd(calls, fd)
    return failed
  }
  return fd
}

const connect_unix = async (calls, { path, timeout_ms = DEFAULT_TIMEOUT_MS } = {}) => {
  const sock = sockaddr_un(path)
  if (sock === null) return new Error('mesh backend: invalid unix socket path')
  const fd = await new_socket(calls, AF_UNIX)
  if (fd instanceof Error) return fd
  const deadline = Date.now() + timeout_ms
  const failed = await with_block(calls, sock.bytes, (ptr) => connect_socket(calls, fd, ptr, sock.length, deadline))
  if (failed instanceof Error) {
    await close_fd(calls, fd)
    return failed
  }
  return fd
}

const accept_fd = async (calls, fd) => {
  const accepted = await calls.accept4.call(fd, NULL_POINTER, NULL_POINTER, SOCK_NONBLOCK | SOCK_CLOEXEC)
  return accepted >= 0 ? accepted : null
}

const buffer_slot = (state, fd, name, size) => {
  let slot = state.buffers.get(fd)
  if (slot === undefined) {
    slot = {}
    state.buffers.set(fd, slot)
  }
  if (slot[name] !== undefined && slot[`${name}_size`] >= size) return null
  if (slot[name] !== undefined) calls_free_soon(state.calls, slot[name])
  slot[name] = null
  slot[`${name}_size`] = size
  return { slot, name, size }
}

const calls_free_soon = (calls, ptr) => {
  calls.free.call(ptr).catch(the_noop)
}

const ensure_buffer = async (calls, state, fd, name, size) => {
  const need = buffer_slot(state, fd, name, size)
  if (need === null) return state.buffers.get(fd)[name]
  const ptr = await calls.malloc.call(BigInt(need.size)).catch(null_pointer)
  if (is_null(ptr)) return new Error('mesh backend: malloc failed')
  need.slot[need.name] = ptr
  return ptr
}

const recv_fd = async (calls, state, fd, max_bytes = RECV_BYTES) => {
  const size = Math.max(1, Math.min(Number(max_bytes) || RECV_BYTES, RECV_BYTES))
  const ptr = await ensure_buffer(calls, state, fd, 'recv', size)
  if (ptr instanceof Error) return ptr
  const n = Number(await calls.recv.call(fd, ptr, BigInt(size), 0))
  if (n > 0) return readMemory(ptr, n)
  if (n === 0) return new Uint8Array(0)
  return null
}

const send_fd = async (calls, state, fd, bytes) => {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (input.length === 0) return 0
  const size = Math.min(input.length, SEND_BYTES)
  const ptr = await ensure_buffer(calls, state, fd, 'send', size)
  if (ptr instanceof Error) return ptr
  await writeMemory(ptr, input.subarray(0, size))
  const n = Number(await calls.send.call(fd, ptr, BigInt(size), MSG_NOSIGNAL))
  return n >= 0 ? n : null
}

const wait_fd = async (calls, state, fd, events, timeout_ms = 0) => {
  const ptr = await ensure_buffer(calls, state, fd, 'poll', POLLFD_BYTES)
  if (ptr instanceof Error) return 0
  const bytes = new Uint8Array(POLLFD_BYTES)
  const view = new DataView(bytes.buffer)
  view.setInt32(0, fd, true)
  view.setInt16(4, events, true)
  await writeMemory(ptr, bytes)
  const rc = await calls.poll.call(ptr, 1n, timeout_ms)
  if (rc <= 0) return 0
  const out = await readMemory(ptr, POLLFD_BYTES)
  return new DataView(out.buffer, out.byteOffset, POLLFD_BYTES).getInt16(6, true)
}

const set_nodelay_fd = async (calls, fd) => {
  const failed = await set_option(calls, fd, IPPROTO_TCP, TCP_NODELAY, 1)
  return failed instanceof Error ? failed : null
}

const set_nonblock_fd = async (calls, fd) => {
  const flags = await calls.fcntl.call(fd, F_GETFL, 0)
  if (flags < 0) return current_error(calls, 'mesh backend: fcntl')
  if ((flags & O_NONBLOCK) !== 0) return null
  const changed = await calls.fcntl.call(fd, F_SETFL, flags | O_NONBLOCK)
  return changed < 0 ? current_error(calls, 'mesh backend: fcntl') : null
}

const close_conn_fd = async (calls, state, fd) => {
  const slot = state.buffers.get(fd)
  if (slot !== undefined) {
    state.buffers.delete(fd)
    await Promise.all(['recv', 'send', 'poll'].map((name) => (slot[name] === undefined || slot[name] === null ? null : calls.free.call(slot[name]).catch(the_noop))))
  }
  await close_fd(calls, fd)
}

const build_adapter = (lib, calls) => {
  const state = { calls, buffers: new Map() }
  return {
    lib,
    listen_tcp: (options) => listen_tcp(calls, options),
    listen_unix: (options) => listen_unix(calls, options),
    accept: (fd) => accept_fd(calls, fd),
    connect_tcp: (options) => connect_tcp(calls, options),
    connect_unix: (options) => connect_unix(calls, options),
    recv: (fd, max_bytes) => recv_fd(calls, state, fd, max_bytes),
    send: (fd, bytes) => send_fd(calls, state, fd, bytes),
    wait: (fd, events, timeout_ms) => wait_fd(calls, state, fd, events, timeout_ms),
    close: (fd) => close_conn_fd(calls, state, fd),
    peer_addr: (fd) => peer_address(calls, fd),
    set_nodelay: (fd) => set_nodelay_fd(calls, fd),
    set_nonblock: (fd) => set_nonblock_fd(calls, fd),
  }
}

export const load_backend = async (library = LIBRARY) => {
  if (backend !== null && library === LIBRARY) return backend
  if (loading === null && library === LIBRARY) {
    loading = open_libc(library)
      .then(({ lib, calls }) => build_adapter(lib, calls), the_error)
      .then((opened) => {
        if (opened instanceof Error) {
          loading = null
          return opened
        }
        backend = opened
        return opened
      })
  }
  if (library !== LIBRARY) {
    const opened = await open_libc(library).catch(the_error)
    return opened instanceof Error ? opened : build_adapter(opened.lib, opened.calls)
  }
  return loading
}
