import { load_shim } from '../backend/shim.js'
import { the_error, the_null } from '../async.js'
import { fence_pointer, fence_query } from 'rt:x11/server/ext/sync-fence.js'
export { fence_trigger } from 'rt:x11/server/ext/sync-fence.js'
const FENCE_BYTES = 8, EXPORT_SYNC_FILE = 0xC0086202, EXPORT_BYTES = 8, EXPORT_FLAGS_AT = 0, EXPORT_FD_AT = 4
const DMA_BUF_SYNC_READ = 1, POLLIN = 1, POLLFD_BYTES = 8
const shim_of = (state) => state.presentShim ?? (state.presentShim = Promise.resolve().then(load_shim).catch(the_null))
const value_of = (bytes) =>
  bytes == null || bytes.length < FENCE_BYTES
    ? null
    : new DataView(bytes.buffer, bytes.byteOffset, FENCE_BYTES).getBigUint64(0, true)
export const read_fence_value = (shim, pointer) => {
  if (pointer == null) return Promise.resolve(null)
  if (shim == null || typeof shim.read_bytes !== 'function') return Promise.resolve(null)
  return Promise.resolve(shim.read_bytes(pointer, FENCE_BYTES)).then(value_of).catch(the_null)
}
export const fence_done = async (fence) => {
  if (fence == null) return true
  const pointer = await fence_pointer(fence)
  if (pointer == null || (fence.shim ?? null) === null) return true
  return fence_query(fence)
}
const timeout_ms = (timeout_us) => Math.max(1, Math.ceil(timeout_us / 1000))
const BLOCKS = new WeakMap()
const block_of = (shim, name, size) => {
  let cache = BLOCKS.get(shim)
  if (cache === undefined) {
    cache = {}
    BLOCKS.set(shim, cache)
  }
  if (cache[name] === undefined) {
    cache[name] = Promise.resolve().then(() => shim.alloc(size)).catch(the_null).then((block) => {
      if (block == null) cache[name] = undefined
      return block
    })
  }
  return cache[name]
}
const read_exported_fd = async (shim, block) => {
  const bytes = await Promise.resolve(shim.read_bytes(block, EXPORT_BYTES)).catch(the_null)
  if (bytes == null || bytes instanceof Error) return -1
  return new DataView(bytes.buffer, bytes.byteOffset, EXPORT_BYTES).getInt32(EXPORT_FD_AT, true)
}
const export_sync_file = async (shim, fd, flags = DMA_BUF_SYNC_READ) => {
  const block = await block_of(shim, 'export', EXPORT_BYTES)
  if (block == null) return -1
  const args = new Uint8Array(EXPORT_BYTES)
  new DataView(args.buffer).setUint32(EXPORT_FLAGS_AT, flags, true)
  await Promise.resolve(shim.write_bytes(block, args)).catch(the_error)
  const result = await Promise.resolve(shim.ioctl(fd, EXPORT_SYNC_FILE, block)).catch(the_error)
  return result instanceof Error || result < 0 ? -1 : await read_exported_fd(shim, block)
}
const poll_sync_file = async (shim, fd, milliseconds) => {
  const block = await block_of(shim, 'poll', POLLFD_BYTES)
  if (block == null) return false
  const bytes = new Uint8Array(POLLFD_BYTES), view = new DataView(bytes.buffer)
  view.setInt32(0, fd, true)
  view.setInt16(4, POLLIN, true)
  await Promise.resolve(shim.write_bytes(block, bytes)).catch(the_error)
  const ready = await Promise.resolve(shim.poll(block, 1, milliseconds)).catch(the_error)
  return !(ready instanceof Error) && ready > 0
}
export const wait_sync_file = async (shim, buffer_fd, timeout_us) => {
  const sync_fd = await export_sync_file(shim, buffer_fd)
  if (!(sync_fd >= 0)) return false
  const signalled = await poll_sync_file(shim, sync_fd, timeout_ms(timeout_us))
  await Promise.resolve(shim.close(sync_fd)).catch(the_error)
  return signalled
}
const dmabuf_ready = async (shim, fd) => {
  if (!(fd >= 0)) return true
  const sync_fd = await export_sync_file(shim, fd)
  if (!(sync_fd >= 0)) return true
  const ready = await poll_sync_file(shim, sync_fd, 0)
  await Promise.resolve(shim.close(sync_fd)).catch(the_error)
  return ready
}
export const wait_dmabuf_read = async (state, pixmap, timeout_us) => {
  if (pixmap == null || !(pixmap.fd >= 0)) return false
  const shim = await shim_of(state)
  return shim === null ? false : wait_sync_file(shim, pixmap.fd, timeout_us)
}
export const pixmap_ready = async (state, pixmap) => {
  if (pixmap == null || !(pixmap.fd >= 0)) return true
  const shim = await shim_of(state)
  return shim === null ? true : dmabuf_ready(shim, pixmap.fd)
}
