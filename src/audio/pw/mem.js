// mem — memfd mappings and client-node notification channels (shim or fake).

const PROT_RW = 3
const MAP_SHARED = 1
const the_error = (error) => error
const is_size = (value) => Number.isInteger(value) && value > 0 && value <= 64 * 1024 * 1024

const has_mem = (shim) =>
  shim !== null && shim !== undefined &&
  typeof shim.memfd_create === 'function' &&
  typeof shim.mmap === 'function' &&
  typeof shim.munmap === 'function' &&
  typeof shim.close === 'function' &&
  typeof shim.ptr_offset === 'function' &&
  typeof shim.read_bytes === 'function' &&
  typeof shim.write_bytes === 'function'

const has_notify = (shim) =>
  shim !== null && shim !== undefined &&
  typeof shim.socket_dgram_unix === 'function' &&
  typeof shim.bind_dgram_unix === 'function' &&
  typeof shim.send_dgram_unix === 'function' &&
  typeof shim.alloc === 'function' &&
  typeof shim.free === 'function' &&
  typeof shim.write_bytes === 'function'

const runtime_dir_from_path = (path) => {
  if (typeof path !== 'string' || path === '') return '/tmp'
  const cut = path.lastIndexOf('/')
  return cut <= 0 ? '/tmp' : path.slice(0, cut)
}

export const create_pw_memory = (options = {}) => {
  const shim = options.shim ?? null
  const available = has_mem(shim)
  let next_fd = Number.isInteger(options.fake_fd_start) ? options.fake_fd_start : 1000

  const create = async (size, name = 'dominux-pw') => {
    if (!is_size(size)) return new Error('pw mem: invalid size')
    if (!available) {
      const fd = next_fd
      next_fd += 1
      return { size, fd, real: false, ptr: null, buffer: new Uint8Array(size) }
    }
    const fd = await Promise.resolve().then(() => shim.memfd_create(name, size)).catch(the_error)
    if (fd instanceof Error || !Number.isInteger(fd) || fd < 0) return new Error('pw mem: memfd_create failed')
    const ptr = await Promise.resolve().then(() => shim.mmap(size, PROT_RW, MAP_SHARED, fd, 0)).catch(the_error)
    if (ptr instanceof Error || ptr === null || ptr === undefined) {
      await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
      return new Error('pw mem: mmap failed')
    }
    return { size, fd, real: true, ptr, buffer: null }
  }

  const bounds_ok = (mem, offset, length) =>
    mem !== null && mem !== undefined &&
    Number.isInteger(offset) && offset >= 0 &&
    Number.isInteger(length) && length >= 0 &&
    offset + length <= mem.size

  const read_bytes = async (mem, offset, length) => {
    if (!bounds_ok(mem, offset, length)) return new Error('pw mem: range out of bounds')
    if (!mem.real) return mem.buffer.slice(offset, offset + length)
    const at = await Promise.resolve().then(() => shim.ptr_offset(mem.ptr, offset)).catch(the_error)
    if (at instanceof Error) return at
    const bytes = await Promise.resolve().then(() => shim.read_bytes(at, length)).catch(the_error)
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
    const at = await Promise.resolve().then(() => shim.ptr_offset(mem.ptr, offset)).catch(the_error)
    if (at instanceof Error) return at
    return Promise.resolve().then(() => shim.write_bytes(at, bytes)).then(() => null, the_error)
  }

  const read_u32 = async (mem, offset) => {
    const bytes = await read_bytes(mem, offset, 4)
    if (bytes instanceof Error) return bytes
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
  }

  const write_u32 = async (mem, offset, value) => {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setUint32(0, value >>> 0, true)
    return write_bytes(mem, offset, bytes)
  }

  const read_i32 = async (mem, offset) => {
    const bytes = await read_bytes(mem, offset, 4)
    if (bytes instanceof Error) return bytes
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true)
  }

  const write_i32 = async (mem, offset, value) => {
    const bytes = new Uint8Array(4)
    new DataView(bytes.buffer).setInt32(0, value | 0, true)
    return write_bytes(mem, offset, bytes)
  }

  const read_u64 = async (mem, offset) => {
    const bytes = await read_bytes(mem, offset, 8)
    if (bytes instanceof Error) return bytes
    const view = new DataView(bytes.buffer, bytes.byteOffset, 8)
    const value = view.getBigUint64(0, true)
    const safe = BigInt(Number.MAX_SAFE_INTEGER)
    return value > safe ? value : Number(value)
  }

  const write_u64 = async (mem, offset, value) => {
    const bytes = new Uint8Array(8)
    const big = typeof value === 'bigint' ? value : BigInt(Math.trunc(value))
    new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, big), true)
    return write_bytes(mem, offset, bytes)
  }

  const close = async (mem) => {
    if (mem === null || mem === undefined) return null
    if (!mem.real) return null
    if (shim !== null && typeof shim.munmap === 'function') {
      await Promise.resolve().then(() => shim.munmap(mem.ptr, mem.size)).catch(the_error)
    }
    await Promise.resolve().then(() => shim.close(mem.fd)).catch(the_error)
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
  if (!has_notify(shim)) {
    const record = {
      kind: 'fake',
      fd: Number.isInteger(options.fake_fd) ? options.fake_fd : 2000 + counter,
      path: null,
      signals: 0,
      closed: false,
      async signal() {
        if (record.closed) return new Error('pw notify: closed')
        record.signals += 1
        if (typeof options.on_signal === 'function') await Promise.resolve().then(() => options.on_signal(record)).catch(the_error)
        return null
      },
      async close() {
        record.closed = true
        return null
      },
    }
    return record
  }
  const pid = await Promise.resolve().then(() => shim.getpid()).catch(() => 0)
  const path = `${base}/.dominux-pw-${pid}-${counter}`
  const fd = await Promise.resolve().then(() => shim.socket_dgram_unix()).catch(the_error)
  if (fd instanceof Error || !Number.isInteger(fd) || fd < 0) return new Error('pw notify: datagram socket failed')
  const bound = await Promise.resolve().then(() => shim.bind_dgram_unix(fd, path, 0o600)).catch(the_error)
  if (bound instanceof Error || bound < 0) {
    await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
    return new Error('pw notify: bind failed')
  }
  const sender = await Promise.resolve().then(() => shim.socket_dgram_unix()).catch(the_error)
  if (sender instanceof Error || !Number.isInteger(sender) || sender < 0) {
    await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
    return new Error('pw notify: sender socket failed')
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
      const pointer = await Promise.resolve().then(() => shim.alloc(8)).catch(the_error)
      if (pointer instanceof Error) return pointer
      try {
        const bytes = new Uint8Array(8)
        new DataView(bytes.buffer).setBigUint64(0, BigInt.asUintN(64, BigInt(Math.trunc(value))), true)
        await Promise.resolve().then(() => shim.write_bytes(pointer, bytes)).catch(the_error)
        const sent = await Promise.resolve().then(() => shim.send_dgram_unix(sender, path, pointer, 8)).catch(the_error)
        if (sent instanceof Error) return sent
        if (sent !== 8) return new Error('pw notify: short datagram write')
        record.signals += 1
        return null
      } finally {
        await Promise.resolve().then(() => shim.free(pointer)).catch(the_error)
      }
    },
    async close() {
      if (record.closed) return null
      record.closed = true
      await Promise.resolve().then(() => shim.close(sender)).catch(the_error)
      await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
      return null
    },
  }
  return record
}
