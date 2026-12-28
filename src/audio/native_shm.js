import { attempt } from '../async.js'
import { has_functions } from './guards.js'
const PROT_RW = 3, MAP_SHARED = 1
const is_size = (value) => Number.isInteger(value) && value > 0 && value <= 64 * 1024 * 1024
const SUPPORTED = ['memfd_create', 'mmap', 'munmap', 'close', 'ptr_offset', 'read_bytes']
export const create_native_shm = (shim) => {
  const pools = new Map()
  let next_shm_id = 1
  const available = has_functions(shim, SUPPORTED)
  const create_shm = async (size = 65536) => {
    if (!available) return new Error('audio: native shm is unavailable')
    if (!is_size(size)) return new Error('audio: invalid shm size')
    const fd = await attempt(() => shim.memfd_create('dominux-audio-shm', size))
    if (fd instanceof Error || !Number.isInteger(fd) || fd < 0) return new Error('audio: cannot create memfd')
    const pointer = await attempt(() => shim.mmap(size, PROT_RW, MAP_SHARED, fd, 0))
    if (pointer instanceof Error || pointer === null || pointer === undefined) {
      await attempt(() => shim.close(fd))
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
    if (
      !Number.isInteger(start) || !Number.isInteger(length) || start < 0 || length <= 0 || start + length > pool.size
    ) {
      return new Error('audio: shm range out of bounds')
    }
    const at = await attempt(() => shim.ptr_offset(pool.pointer, start))
    if (at instanceof Error) return at
    const bytes = await attempt(() => shim.read_bytes(at, length))
    if (bytes instanceof Error) return bytes
    return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0)
  }
  const release_shm = async (shm_id) => {
    const pool = pools.get(Number(shm_id)) ?? null
    if (pool === null) return new Error('audio: unknown shm id')
    pools.delete(pool.shm_id)
    await attempt(() => shim.munmap(pool.pointer, pool.size))
    await attempt(() => shim.close(pool.fd))
    return null
  }
  const release_all = async () => {
    for (const shm_id of [...pools.keys()]) await release_shm(shm_id)
    return null
  }
  return { available, create_shm, read, release_shm, release_all }
}
