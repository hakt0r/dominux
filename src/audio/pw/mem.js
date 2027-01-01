import { readFile, remove } from 'rt:io'
import { unix } from 'rt:net'
import { attempt } from '../../async.js'
import { has_functions } from '../guards.js'
const PROT_RW = 3
const MAP_SHARED = 1
const NOTIFY_MODE = 0o600
const NOTIFY_TIMEOUT_MS = 5000
const is_size = (value) => Number.isInteger(value) && value > 0 && value <= 64 * 1024 * 1024
const MEM_FUNCS = ['memfd_create', 'mmap', 'munmap', 'close', 'ptr_offset', 'read_bytes', 'write_bytes']
let abstract_counter = 0
const runtime_dir_from_path = (path) => {
  if (typeof path !== 'string' || path === '') return '/tmp'
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/tmp' : path.slice(0, cut)
}
const self_pid = async () => {
  const text = await attempt(() => readFile('/proc/self/stat', { encoding: 'utf8' }))
  if (text instanceof Error) return 0
  return Number.parseInt(String(text).split(' ')[0], 10) || 0
}
const signal_bytes = (value) => {
  const bytes = new Uint8Array(8)
  new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(value))), true)
  return bytes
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
  const base = runtime_dir_from_path(options.path)
  const counter = Number.isInteger(options.counter) ? options.counter : Math.floor(Math.random() * 100000)
  const pid = await self_pid()
  const path = `${base}/.dominux-pw-${pid}-${counter}`
  abstract_counter += 1
  const sender_name = `dominux-pw-sender-${pid}-${counter}-${abstract_counter}`
  await attempt(() => remove(path))
  const bound = await attempt(() => unix.dgram.bind({ path }, { mode: NOTIFY_MODE }))
  if (bound instanceof Error) return new Error('pw notify: bind failed')
  const sender = await attempt(() => unix.dgram.bind({ abstract: sender_name }))
  if (sender instanceof Error) {
    await attempt(() => bound.close())
    return new Error('pw notify: sender socket failed')
  }
  const record = {
    kind: 'dgram',
    fd: bound.fd,
    sender_fd: sender.fd,
    path,
    signals: 0,
    closed: false,
    async signal(value = 1) {
      if (record.closed) return new Error('pw notify: closed')
      const bytes = signal_bytes(value)
      const sent = await attempt(() => sender.send(bytes, { path }, { timeout: NOTIFY_TIMEOUT_MS }))
      if (sent instanceof Error) return sent
      if (Number(sent) !== bytes.length) return new Error('pw notify: short datagram write')
      record.signals += 1
      return null
    },
    async close() {
      if (record.closed) return null
      record.closed = true
      await attempt(() => sender.close())
      await attempt(() => bound.close())
      await attempt(() => remove(path))
      return null
    },
  }
  return record
}
