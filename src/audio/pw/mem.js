import { attempt, attempt_or } from '../../async.js'
import { has_functions } from '../guards.js'
const PROT_RW = 3
const MAP_SHARED = 1
const is_size = (value) => Number.isInteger(value) && value > 0 && value <= 64 * 1024 * 1024
const MEM_FUNCS = ['memfd_create', 'mmap', 'munmap', 'close', 'ptr_offset', 'read_bytes', 'write_bytes']
const NOTIFY_FUNCS = ['socket_dgram_unix', 'bind_dgram_unix', 'send_dgram_unix', 'alloc', 'free', 'write_bytes']
const runtime_dir_from_path = (path) => {
  if (typeof path !== 'string' || path === '') return '/tmp'
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/tmp' : path.slice(0, cut)
}
export const create_pw_memory = (options = {}) => {
  const shim = options.shim ?? null
  const available = has_functions(shim, MEM_FUNCS)
  let next_fd = Number.isInteger(options.fake_fd_start) ? options.fake_fd_start : 1000
  const create = async (size, name = 'dominux-pw') => {
    if (!is_size(size)) return new Error('pw mem: invalid size')
    if (!available) {
      const fd = next_fd
      next_fd += 1
      return { size, fd, real: false, ptr: null, buffer: new Uint8Array(size) }
    }
    const fd = await attempt(() => shim.memfd_create(name, size))
    if (fd instanceof Error || !Number.isInteger(fd) || fd < 0) return new Error('pw mem: memfd_create failed')
    const ptr = await attempt(() => shim.mmap(size, PROT_RW, MAP_SHARED, fd, 0))
    if (ptr instanceof Error || ptr === null || ptr === undefined) {
      await attempt(() => shim.close(fd))
      return new Error('pw mem: mmap failed')
    }
    return { size, fd, real: true, ptr, buffer: null }
  }
  const bounds_ok = (mem, offset, length) =>
    mem !== null && mem !== undefined && Number.isInteger(offset) && offset >= 0 &&
    Number.isInteger(length) && length >= 0 && offset + length <= mem.size
  const read_bytes = async (mem, offset, length) => {
    if (!bounds_ok(mem, offset, length)) return new Error('pw mem: range out of bounds')
    if (!mem.real) return mem.buffer.slice(offset, offset + length)
    const at = await attempt(() => shim.ptr_offset(mem.ptr, offset))
    if (at instanceof Error) return at
    const bytes = await attempt(() => shim.read_bytes(at, length))
    if (bytes instanceof Error) return bytes
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0)
  }
  const write_bytes = async (mem, offset, bytes) => {
    if (!(bytes instanceof Uint8Array)) return new Error('pw mem: write expects bytes')
    if (!bounds_ok(mem, offset, bytes.length)) return new Error('pw mem: range out of bounds')
    if (!mem.real) {
      mem.buffer.set(bytes, offset)
      return null
    }
    const at = await attempt(() => shim.ptr_offset(mem.ptr, offset))
    if (at instanceof Error) return at
    const result = await attempt(() => shim.write_bytes(at, bytes))
    return result instanceof Error ? result : null
  }
  const read_number = async (mem, offset, read, size) => {
    const bytes = await read_bytes(mem, offset, size)
    if (bytes instanceof Error) return bytes
    return read(new DataView(bytes.buffer, bytes.byteOffset, size))
  }
  const write_number = async (mem, offset, size, write) => {
    const bytes = new Uint8Array(size)
    write(new DataView(bytes.buffer))
    return write_bytes(mem, offset, bytes)
  }
  const read_u32 = (mem, offset) => read_number(mem, offset, (v) => v.getUint32(0, true), 4)
  const write_u32 = (mem, offset, value) => write_number(mem, offset, 4, (v) => v.setUint32(0, value >>> 0, true))
  const read_i32 = (mem, offset) => read_number(mem, offset, (v) => v.getInt32(0, true), 4)
  const write_i32 = (mem, offset, value) => write_number(mem, offset, 4, (v) => v.setInt32(0, value | 0, true))
  const read_u64 = async (mem, offset) => {
    const bytes = await read_bytes(mem, offset, 8)
    if (bytes instanceof Error) return bytes
    const value = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true)
    return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value)
  }
  const write_u64 = (mem, offset, value) => {
    const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value))
    return write_number(mem, offset, 8, (v) => v.setBigUint64(0, BigInt.asUintN(64, big), true))
  }
  const close = async (mem) => {
    if (mem === null || mem === undefined || !mem.real) return null
    if (shim !== null && typeof shim.munmap === 'function') await attempt(() => shim.munmap(mem.ptr, mem.size))
    await attempt(() => shim.close(mem.fd))
    return null
  }
  return {
    available,
    create,
    read_bytes,
    write_bytes,
    read_u32,
    write_u32,
    read_i32,
    write_i32,
    read_u64,
    write_u64,
    close,
  }
}
export const create_pw_notify = async (options = {}) => {
  const shim = options.shim ?? null
  const base = runtime_dir_from_path(options.path)
  const counter = Number.isInteger(options.counter) ? options.counter : Math.floor(Math.random() * 100000)
  if (!has_functions(shim, NOTIFY_FUNCS)) {
    const record = {
      kind: 'fake',
      fd: Number.isInteger(options.fake_fd) ? options.fake_fd : 2000 + counter,
      path: null,
      signals: 0,
      closed: false,
      async signal() {
        if (record.closed) return new Error('pw notify: closed')
        record.signals += 1
        if (typeof options.on_signal === 'function') await attempt(() => options.on_signal(record))
        return null
      },
      async close() {
        record.closed = true
        return null
      },
    }
    return record
  }
  const pid = await attempt_or(() => shim.getpid(), 0)
  const path = `${base}/.dominux-pw-${pid}-${counter}`
  const fd = await attempt(() => shim.socket_dgram_unix())
  if (fd instanceof Error || !Number.isInteger(fd) || fd < 0) return new Error('pw notify: datagram socket failed')
  const bound = await attempt(() => shim.bind_dgram_unix(fd, path, 0o600))
  if (bound instanceof Error || bound < 0) {
    await attempt(() => shim.close(fd))
    return new Error('pw notify: bind failed')
  }
  const sender = await attempt(() => shim.socket_dgram_unix())
  if (sender instanceof Error || !Number.isInteger(sender) || sender < 0) {
    await attempt(() => shim.close(fd))
    return new Error('pw notify: sender socket failed')
  }
  const signal_bytes = (value) => {
    const bytes = new Uint8Array(8)
    new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(value))), true)
    return bytes
  }
  const record = {
    kind: 'shim',
    fd,
    sender,
    path,
    signals: 0,
    closed: false,
    async signal(value = 1) {
      if (record.closed) return new Error('pw notify: closed')
      const pointer = await attempt(() => shim.alloc(8))
      if (pointer instanceof Error) return pointer
      const written = await attempt(() => shim.write_bytes(pointer, signal_bytes(value)))
      const sent = written instanceof Error
        ? written
        : await attempt(() => shim.send_dgram_unix(sender, path, pointer, 8))
      await attempt(() => shim.free(pointer))
      if (sent instanceof Error) return sent
      if (sent !== 8) return new Error('pw notify: short datagram write')
      record.signals += 1
      return null
    },
    async close() {
      if (record.closed) return null
      record.closed = true
      await attempt(() => shim.close(sender))
      await attempt(() => shim.close(fd))
      return null
    },
  }
  return record
}
