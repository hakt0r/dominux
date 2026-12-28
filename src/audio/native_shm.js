// native_shm — shim-backed memfd pools for the Pulse SHM fallback transport.

const PROT_RW = 3
const MAP_SHARED = 1
const the_error = (error) => error
const is_size = (value) => Number.isInteger(value) && value > 0 && value <= 64 * 1024 * 1024

const supports = (shim) =>
  shim !== null && shim !== undefined &&
  typeof shim.memfd_create === 'function' &&
  typeof shim.mmap === 'function' &&
  typeof shim.munmap === 'function' &&
  typeof shim.close === 'function' &&
  typeof shim.ptr_offset === 'function' &&
  typeof shim.read_bytes === 'function'

export const create_native_shm = (shim) => {
  const pools = new Map()
  let next_shm_id = 1
  const available = supports(shim)

  const create_shm = async (size = 65536) => {
    if (!available) return new Error('audio: native shm is unavailable')
    if (!is_size(size)) return new Error('audio: invalid shm size')
    const fd = await Promise.resolve().then(() => shim.memfd_create('dominux-audio-shm', size)).catch(the_error)
    if (fd instanceof Error || !Number.isInteger(fd) || fd < 0) {
      return new Error('audio: cannot create memfd')
    }
    const pointer = await Promise.resolve().then(() => shim.mmap(size, PROT_RW, MAP_SHARED, fd, 0)).catch(the_error)
    if (pointer instanceof Error || pointer === null || pointer === undefined) {
      await Promise.resolve().then(() => shim.close(fd)).catch(the_error)
      return new Error('audio: cannot map memfd')
    }
    const shm_id = next_shm_id
    next_shm_id += 1
    pools.set(shm_id, { shm_id, fd, size, pointer })
    return { shm_id, fd, size }
  }

  const read = async (info) => {
    if (!available) return new Error('audio: native shm is unavailable')
    const pool = pools.get(Number(info?.shm_id)) ?? null
    if (pool === null) return new Error('audio: unknown shm id')
    const start = Number(info.index)
    const length = Number(info.length)
    if (!Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length <= 0 ||
      start + length > pool.size) {
      return new Error('audio: shm range out of bounds')
    }
    const at = await Promise.resolve().then(() => shim.ptr_offset(pool.pointer, start)).catch(the_error)
    if (at instanceof Error) return at
    const bytes = await Promise.resolve().then(() => shim.read_bytes(at, length)).catch(the_error)
    if (bytes instanceof Error) return bytes
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0)
  }

  const release_shm = async (shm_id) => {
    const pool = pools.get(Number(shm_id)) ?? null
    if (pool === null) return new Error('audio: unknown shm id')
    pools.delete(pool.shm_id)
    await Promise.resolve().then(() => shim.munmap(pool.pointer, pool.size)).catch(the_error)
    await Promise.resolve().then(() => shim.close(pool.fd)).catch(the_error)
    return null
  }

  const release_all = async () => {
    for (const shm_id of [...pools.keys()]) await release_shm(shm_id)
    return null
  }

  return { available, create_shm, read, release_shm, release_all }
}
